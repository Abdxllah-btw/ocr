/**
 * OCR Engine — Searchable OCR PDF Reconstruction
 * Client-side PDF & Image processing with Tesseract.js & pdf-lib
 */

// Configure pdf.js worker
pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

// Application State
const state = {
  file: null,
  fileType: null, // 'pdf' or 'image'
  pdfDoc: null,
  pages: [], // Array of { pageNum, width, height, dataUrl, imgBlob, text, words, ocrDone }
  currentPageIndex: 0,
  isProcessing: false,
  cancelled: false,
  outputMode: 'searchable', // 'searchable' or 'enhanced'
  viewMode: 'original', // 'original' or 'ocr'
  generatedPdfBytes: null,
  generatedPdfName: '',
  generatedTextPdfBytes: null,
  generatedTextPdfName: '',
  cacheHit: false,
  cacheKey: null,
  fileArrayBuffer: null
};

// DOM Elements
const dropZone = document.getElementById('dropZone');
const fileInput = document.getElementById('fileInput');
const docInfo = document.getElementById('docInfo');
const docName = document.getElementById('docName');
const docPageCount = document.getElementById('docPageCount');
const pageList = document.getElementById('pageList');
const statusText = document.getElementById('statusText');
const statusDetail = document.getElementById('statusDetail');
const ocrAllBtn = document.getElementById('ocrAllBtn');
const downloadPdfBtn = document.getElementById('downloadPdfBtn');
const clearBtn = document.getElementById('clearBtn');
const prevPageBtn = document.getElementById('prevPageBtn');
const nextPageBtn = document.getElementById('nextPageBtn');
const pageIndicator = document.getElementById('pageIndicator');
const viewOriginalBtn = document.getElementById('viewOriginalBtn');
const viewOcrBtn = document.getElementById('viewOcrBtn');
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const textOverlay = document.getElementById('textOverlay');
const emptyState = document.getElementById('emptyState');
const pageTitle = document.getElementById('pageTitle');
const copyBtn = document.getElementById('copyBtn');
const downloadTxtBtn = document.getElementById('downloadTxtBtn');
const output = document.getElementById('output');
const progressOverlay = document.getElementById('progressOverlay');
const progressText = document.getElementById('progressText');
const progressBar = document.getElementById('progressBar');
const progressSub = document.getElementById('progressSub');
const cancelOcrBtn = document.getElementById('cancelOcrBtn');
const themeToggle = document.getElementById('themeToggle');
const outputModeSelect = document.getElementById('outputMode');

// Initialize Tesseract Worker pool (singleton)
let tesseractWorker = null;

// Cache version - bump this to invalidate all cached OCR results
const CACHE_VERSION = 'v1';
const CACHE_KEY_PREFIX = 'ocr_cache_';

// Simple hash function for file content (FNV-1a 32-bit)
function hashFileContent(buffer) {
  let hash = 2166136261;
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

// Save OCR results + generated PDFs to localStorage cache
function saveCache(key) {
  try {
    const payload = {
      version: CACHE_VERSION,
      timestamp: Date.now(),
      fileName: state.file ? state.file.name : '',
      fileType: state.fileType,
      pages: state.pages.map(p => ({
        pageNum: p.pageNum,
        originalWidth: p.originalWidth,
        originalHeight: p.originalHeight,
        text: p.text,
        words: p.words,
        ocrDone: p.ocrDone
      })),
      generatedPdfName: state.generatedPdfName,
      generatedTextPdfName: state.generatedTextPdfName
    };
    // Store PDF bytes as base64 (large but works in localStorage)
    if (state.generatedPdfBytes) {
      payload.generatedPdfBytes = btoa(String.fromCharCode(...new Uint8Array(state.generatedPdfBytes)));
    }
    if (state.generatedTextPdfBytes) {
      payload.generatedTextPdfBytes = btoa(String.fromCharCode(...new Uint8Array(state.generatedTextPdfBytes)));
    }
    localStorage.setItem(CACHE_KEY_PREFIX + key, JSON.stringify(payload));
    console.log('[Cache] Saved', key, 'pages:', payload.pages.length);
  } catch (err) {
    console.warn('[Cache] Save failed:', err.message);
  }
}

// Load OCR results + generated PDFs from localStorage cache
function loadCache(key) {
  try {
    const raw = localStorage.getItem(CACHE_KEY_PREFIX + key);
    if (!raw) return null;
    const payload = JSON.parse(raw);
    if (payload.version !== CACHE_VERSION) {
      console.log('[Cache] Version mismatch, ignoring');
      return null;
    }
    // Restore PDF bytes
    if (payload.generatedPdfBytes) {
      const bin = atob(payload.generatedPdfBytes);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      state.generatedPdfBytes = arr.buffer;
    }
    if (payload.generatedTextPdfBytes) {
      const bin = atob(payload.generatedTextPdfBytes);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      state.generatedTextPdfBytes = arr.buffer;
    }
    state.generatedPdfName = payload.generatedPdfName || '';
    state.generatedTextPdfName = payload.generatedTextPdfName || '';
    // Keep rendered page objects (images), overlay cached text/words
    state.cachePages = payload.pages;
    state.cacheHit = true;
    console.log('[Cache] Hit', key, 'pages:', payload.pages.length);
    return true;
  } catch (err) {
    console.warn('[Cache] Load failed:', err.message);
    return null;
  }
}

async function getTesseractWorker(progressCallback) {
  if (!tesseractWorker) {
    statusText.textContent = 'Initializing OCR Engine…';
    tesseractWorker = await Tesseract.createWorker('eng', 1, {
      logger: m => {
        if (m.status === 'recognizing text' && progressCallback) {
          progressCallback(m.progress);
        }
      }
    });
  }
  return tesseractWorker;
}

// Event Listeners
dropZone.addEventListener('click', () => fileInput.click());
dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('dragover'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', e => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
    handleFile(e.dataTransfer.files[0]);
  }
});
fileInput.addEventListener('change', e => {
  if (e.target.files && e.target.files.length > 0) {
    handleFile(e.target.files[0]);
  }
});

outputModeSelect.addEventListener('change', e => {
  state.outputMode = e.target.value;
});

prevPageBtn.addEventListener('click', () => {
  if (state.currentPageIndex > 0) {
    state.currentPageIndex--;
    renderCurrentPage();
  }
});

nextPageBtn.addEventListener('click', () => {
  if (state.currentPageIndex < state.pages.length - 1) {
    state.currentPageIndex++;
    renderCurrentPage();
  }
});

viewOriginalBtn.addEventListener('click', () => {
  state.viewMode = 'original';
  viewOriginalBtn.classList.add('active');
  viewOcrBtn.classList.remove('active');
  textOverlay.classList.remove('visible');
  renderCurrentPage();
});

viewOcrBtn.addEventListener('click', () => {
  state.viewMode = 'ocr';
  viewOcrBtn.classList.add('active');
  viewOriginalBtn.classList.remove('active');
  textOverlay.classList.add('visible');
  renderCurrentPage();
});

copyBtn.addEventListener('click', () => {
  if (output.value) {
    navigator.clipboard.writeText(output.value);
    const orig = copyBtn.textContent;
    copyBtn.textContent = 'Copied!';
    setTimeout(() => copyBtn.textContent = orig, 1500);
  }
});

downloadTxtBtn.addEventListener('click', () => {
  const p = state.pages[state.currentPageIndex];
  if (!p || !p.text) return;
  const blob = new Blob([p.text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${state.file.name.replace(/\.[^/.]+$/, '')}_page_${p.pageNum}.txt`;
  a.click();
  URL.revokeObjectURL(url);
});

downloadPdfBtn.addEventListener('click', () => {
  if (!state.generatedPdfBytes) return;
  const blob = new Blob([state.generatedPdfBytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = state.generatedPdfName || 'Searchable_OCR.pdf';
  a.click();
  URL.revokeObjectURL(url);
});

downloadTxtPdfBtn.addEventListener('click', () => {
  if (!state.generatedTextPdfBytes) return;
  const blob = new Blob([state.generatedTextPdfBytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = state.generatedTextPdfName || 'Text_OCR.pdf';
  a.click();
  URL.revokeObjectURL(url);
});

clearBtn.addEventListener('click', resetApp);
cancelOcrBtn.addEventListener('click', () => {
  state.cancelled = true;
  hideProgress();
});

themeToggle.addEventListener('click', () => {
  const isDark = document.body.getAttribute('data-theme') === 'dark';
  if (isDark) {
    document.body.removeAttribute('data-theme');
    themeToggle.textContent = '🌙';
  } else {
    document.body.setAttribute('data-theme', 'dark');
    themeToggle.textContent = '☀️';
  }
});

ocrAllBtn.addEventListener('click', runOcrAndBuildPdf);

// File Handler
async function handleFile(file) {
  resetApp();
  state.file = file;
  const ext = file.name.split('.').pop().toLowerCase();

  showProgress('Loading document…', 0, 'Parsing input file format');

  try {
    // Hash file content for cache lookup
    state.fileArrayBuffer = await file.arrayBuffer();
    const cacheKey = hashFileContent(state.fileArrayBuffer);
    state.cacheKey = cacheKey;

    if (ext === 'pdf' || file.type === 'application/pdf') {
      state.fileType = 'pdf';
      const loadingTask = pdfjsLib.getDocument({ data: state.fileArrayBuffer });
      state.pdfDoc = await loadingTask.promise;
      const numPages = state.pdfDoc.numPages;

      docName.textContent = file.name;
      docPageCount.textContent = `${numPages} page${numPages > 1 ? 's' : ''}`;
      docInfo.classList.remove('hidden');
      pageList.classList.remove('hidden');

      for (let i = 1; i <= numPages; i++) {
        updateProgress('Loading document…', (i / numPages) * 100, `Rendering page ${i} of ${numPages}`);
        const page = await state.pdfDoc.getPage(i);
        const viewport = page.getViewport({ scale: 1.5 }); // High-res render for OCR & preview

        const c = document.createElement('canvas');
        const cx = c.getContext('2d');
        c.width = viewport.width;
        c.height = viewport.height;

        await page.render({ canvasContext: cx, viewport }).promise;

        const dataUrl = c.toDataURL('image/jpeg', 0.92);
        const imgBlob = await new Promise(resolve => c.toBlob(resolve, 'image/jpeg', 0.92));

        state.pages.push({
          pageNum: i,
          width: viewport.width,
          height: viewport.height,
          originalWidth: page.getViewport({ scale: 1.0 }).width,
          originalHeight: page.getViewport({ scale: 1.0 }).height,
          dataUrl,
          imgBlob,
          text: '',
          words: [],
          ocrDone: false
        });
      }
    } else if (file.type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'tiff', 'bmp'].includes(ext)) {
      state.fileType = 'image';
      docName.textContent = file.name;
      docPageCount.textContent = '1 page';
      docInfo.classList.remove('hidden');
      pageList.classList.remove('hidden');

      const dataUrl = await readFileAsDataURL(file);
      const img = await loadImage(dataUrl);

      state.pages.push({
        pageNum: 1,
        width: img.naturalWidth,
        height: img.naturalHeight,
        originalWidth: img.naturalWidth,
        originalHeight: img.naturalHeight,
        dataUrl,
        imgBlob: file,
        text: '',
        words: [],
        ocrDone: false
      });
    } else {
      throw new Error('Unsupported file format. Please provide a PDF or image file.');
    }

    // Check cache for previously OCR'd results of this exact file
    const cached = loadCache(cacheKey);
    if (cached) {
      // Merge cached text/words into rendered pages (match by pageNum)
      state.pages.forEach(p => {
        const cp = (state.cachePages || []).find(c => c.pageNum === p.pageNum);
        if (cp) {
          p.text = cp.text || '';
          p.words = cp.words || [];
          p.ocrDone = cp.ocrDone || false;
        }
      });
      // Cache hit: restore generated PDFs and enable downloads
      if (state.generatedPdfBytes) {
        downloadPdfBtn.classList.remove('hidden');
        downloadPdfBtn.disabled = false;
      }
      if (state.generatedTextPdfBytes) {
        downloadTxtPdfBtn.classList.remove('hidden');
        downloadTxtPdfBtn.disabled = false;
      }
      statusText.textContent = `Loaded ${state.pages.length} page(s) — cached OCR results`;
      statusDetail.textContent = 'OCR results restored from cache, no re-run needed';
    } else {
      statusText.textContent = `Loaded ${state.pages.length} page(s)`;
      statusDetail.textContent = 'Ready for OCR';
    }

    buildPageListUI();
    state.currentPageIndex = 0;
    renderCurrentPage();

    ocrAllBtn.removeAttribute('disabled');
    clearBtn.removeAttribute('disabled');

    hideProgress();
  } catch (err) {
    console.error(err);
    hideProgress();
    alert(`Error loading file: ${err.message}`);
    resetApp();
  }
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

// UI Builders
function buildPageListUI() {
  pageList.innerHTML = '';
  state.pages.forEach((p, idx) => {
    const item = document.createElement('div');
    item.className = `page-item ${idx === state.currentPageIndex ? 'active' : ''}`;
    item.id = `pageItem-${idx}`;
    item.innerHTML = `
      <img src="${p.dataUrl}" class="page-thumb" />
      <div class="page-item-meta">
        <div class="page-item-title">Page ${p.pageNum}</div>
        <div class="page-item-status" id="pageStatus-${idx}">${p.ocrDone ? 'OCR Complete' : 'Pending'}</div>
      </div>
    `;
    item.addEventListener('click', () => {
      state.currentPageIndex = idx;
      renderCurrentPage();
    });
    pageList.appendChild(item);
  });
}

function updatePageListUI() {
  state.pages.forEach((p, idx) => {
    const item = document.getElementById(`pageItem-${idx}`);
    const statusEl = document.getElementById(`pageStatus-${idx}`);
    if (item) {
      if (idx === state.currentPageIndex) item.classList.add('active');
      else item.classList.remove('active');
    }
    if (statusEl) {
      if (p.ocrDone) {
        statusEl.textContent = 'OCR Complete';
        statusEl.className = 'page-item-status done';
      } else {
        statusEl.textContent = 'Pending';
        statusEl.className = 'page-item-status';
      }
    }
  });
}

// Render Current Page
function renderCurrentPage() {
  if (state.pages.length === 0) {
    emptyState.classList.remove('hidden');
    canvas.style.display = 'none';
    return;
  }

  emptyState.classList.add('hidden');
  canvas.style.display = 'block';

  const p = state.pages[state.currentPageIndex];
  const img = new Image();
  img.onload = () => {
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Apply image enhancement if mode B is selected and enhancement enabled
    if (state.outputMode === 'enhanced') {
      ctx.filter = 'contrast(125%) brightness(105%) grayscale(100%)';
    } else {
      ctx.filter = 'none';
    }

    ctx.drawImage(img, 0, 0);
    ctx.filter = 'none';

    // Render OCR text overlay if viewMode is 'ocr'
    renderTextOverlayBoxes(p);
  };
  img.src = p.dataUrl;

  pageIndicator.textContent = `Page ${state.currentPageIndex + 1} of ${state.pages.length}`;
  prevPageBtn.disabled = state.currentPageIndex === 0;
  nextPageBtn.disabled = state.currentPageIndex === state.pages.length - 1;

  output.value = p.text || (p.ocrDone ? '(No text recognized on this page)' : '(OCR not run yet)');
  pageTitle.textContent = `Page ${p.pageNum} Text &amp; OCR Results`;
  copyBtn.disabled = !p.text;
  downloadTxtBtn.disabled = !p.text;

  updatePageListUI();
}

function renderTextOverlayBoxes(pageObj) {
  textOverlay.innerHTML = '';
  // Match overlay dimensions to canvas displayed size
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.clientWidth / canvas.width;
  const scaleY = canvas.clientHeight / canvas.height;

  textOverlay.style.width = `${canvas.clientWidth}px`;
  textOverlay.style.height = `${canvas.clientHeight}px`;
  textOverlay.style.left = `${canvas.offsetLeft}px`;
  textOverlay.style.top = `${canvas.offsetTop}px`;

  if (pageObj.words && pageObj.words.length > 0) {
    pageObj.words.forEach(w => {
      const box = document.createElement('div');
      box.className = 'ocr-box';
      box.style.left = `${w.bbox.x0 * scaleX}px`;
      box.style.top = `${w.bbox.y0 * scaleY}px`;
      box.style.width = `${(w.bbox.x1 - w.bbox.x0) * scaleX}px`;
      box.style.height = `${(w.bbox.y1 - w.bbox.y0) * scaleY}px`;
      box.style.fontSize = `${Math.max(8, (w.bbox.y1 - w.bbox.y0) * scaleY * 0.75)}px`;
      box.textContent = w.text;
      textOverlay.appendChild(box);
    });
  }
}

// OCR & PDF Reconstruction Pipeline
async function runOcrAndBuildPdf() {
  if (state.isProcessing || state.pages.length === 0) return;
  state.isProcessing = true;
  state.cancelled = false;

  showProgress('Running OCR on document…', 0, 'Starting Tesseract.js worker…');
  cancelOcrBtn.classList.remove('hidden');

  try {
    const worker = await getTesseractWorker(prog => {
      const globalProg = ((currentOCRPage + prog) / state.pages.length) * 100;
      updateProgress(`Running OCR (Page ${currentOCRPage + 1}/${state.pages.length})`, globalProg, `Recognizing text: ${Math.round(prog * 100)}%`);
    });

    let currentOCRPage = 0;
    for (let i = 0; i < state.pages.length; i++) {
      if (state.cancelled) break;
      currentOCRPage = i;
      const p = state.pages[i];

      updateProgress(`Running OCR — Page ${i + 1} of ${state.pages.length}`, (i / state.pages.length) * 100, 'Processing image layout &amp; text recognition');

      const ret = await worker.recognize(p.dataUrl);
      p.text = ret.data.text;

      // Extract word bounding boxes
      p.words = [];
      if (ret.data.words && ret.data.words.length > 0) {
        ret.data.words.forEach(w => {
          if (w.bbox && w.text && w.text.trim().length > 0) {
            p.words.push({
              text: w.text,
              confidence: w.confidence,
              bbox: {
                x0: w.bbox.x0,
                y0: w.bbox.y0,
                x1: w.bbox.x1,
                y1: w.bbox.y1
              }
            });
          }
        });
      }

      p.ocrDone = true;
      updatePageListUI();
    }

    if (state.cancelled) {
      hideProgress();
      state.isProcessing = false;
      return;
    }

    // Build Searchable PDF using pdf-lib
    updateProgress('Building Searchable PDF…', 90, 'Assembling invisible text layers and page images…');
    await buildSearchablePdf();

    // Build plain-text PDF (one page per original page, extracted text)
    updateProgress('Building Text PDF…', 94, 'Laying out extracted text into a PDF');
    await buildTextPdf();

    // Save results to localStorage cache
    if (state.cacheKey) saveCache(state.cacheKey, null);

    hideProgress();
    state.isProcessing = false;
    renderCurrentPage();

    downloadPdfBtn.classList.remove('hidden');
    downloadPdfBtn.disabled = false;
    downloadTxtPdfBtn.classList.remove('hidden');
    downloadTxtPdfBtn.disabled = false;
    statusText.textContent = 'OCR & PDF Reconstruction Complete!';
    statusDetail.textContent = 'Searchable PDF ready for download';
  } catch (err) {
    console.error(err);
    hideProgress();
    state.isProcessing = false;
    alert(`OCR Error: ${err.message}`);
  }
}

// PDF Reconstruction with pdf-lib & Invisible Text Layer (Rendering Mode 3)
async function buildSearchablePdf() {
  const { PDFDocument, rgb } = PDFLib;
  const pdfDoc = await PDFDocument.create();

  // Embed standard font for invisible text layer (Helvetica)
  const font = await pdfDoc.embedFont(PDFLib.StandardFonts.Helvetica);

  for (let i = 0; i < state.pages.length; i++) {
    const p = state.pages[i];

    // Create PDF page matching original dimensions
    const pdfPage = pdfDoc.addPage([p.originalWidth, p.originalHeight]);

    // Embed page image (JPEG)
    let embeddedImg;
    if (p.imgBlob instanceof Blob) {
      const arrayBuf = await p.imgBlob.arrayBuffer();
      embeddedImg = await pdfDoc.embedJpg(arrayBuf);
    } else {
      // Fallback if Blob not directly available
      const resp = await fetch(p.dataUrl);
      const buf = await resp.arrayBuffer();
      embeddedImg = await pdfDoc.embedJpg(buf);
    }

    // Draw visible background image
    pdfPage.drawImage(embeddedImg, {
      x: 0,
      y: 0,
      width: p.originalWidth,
      height: p.originalHeight,
    });

    // Add Invisible Text Layer (Rendering Mode 3 = Neither fill nor stroke text - invisible but selectable/searchable)
    if (p.words && p.words.length > 0) {
      // Scale factor from OCR image dimensions to PDF page dimensions
      const scaleX = p.originalWidth / p.width;
      const scaleY = p.originalHeight / p.height;

      // Set text rendering mode to 3 (invisible) via pdf-lib content stream operators
      // PDF operators: 3 Tr
      pdfPage.pushOperators(PDFLib.PDFOperator.of('Tr', 3));

      for (const w of p.words) {
        // Convert Tesseract bbox (top-left origin) to PDF coordinate system (bottom-left origin)
        const pdfX = w.bbox.x0 * scaleX;
        const boxHeight = (w.bbox.y1 - w.bbox.y0) * scaleY;
        const boxWidth = (w.bbox.x1 - w.bbox.x0) * scaleX;
        const tesseractYTop = w.bbox.y0 * scaleY;
        const pdfY = p.originalHeight - tesseractYTop - boxHeight;

        // Calculate appropriate font size to fit bounding box height
        const fontSize = Math.max(6, boxHeight * 0.85);

        // Measure text width to scale horizontal advance if needed
        const textWidth = font.widthOfTextAtSize(w.text, fontSize);
        const xScale = textWidth > 0 ? (boxWidth / textWidth) : 1;

        // Draw text using transformation matrix or direct position
        pdfPage.pushOperators(
          PDFLib.PDFOperator.of('BT'),
          PDFLib.PDFOperator.of('Tf', [font.name, fontSize]),
          // Tm operator sets text matrix: [a b c d e f] -> [scaleX 0 0 1 pdfX pdfY]
          PDFLib.PDFOperator.of('Tm', [xScale, 0, 0, 1, pdfX, Math.max(0, pdfY)]),
          PDFLib.PDFOperator.of('Tj', [w.text]),
          PDFLib.PDFOperator.of('ET')
        );
      }
    }
  }

  state.generatedPdfBytes = await pdfDoc.save();
  const baseName = state.file ? state.file.name.replace(/\.[^/.]+$/, '') : 'document';
  state.generatedPdfName = `${baseName}_searchable.pdf`;
}

// Build a plain-text PDF: one page per original page, extracted text laid out
async function buildTextPdf() {
  const { PDFDocument, rgb } = PDFLib;
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(PDFLib.StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(PDFLib.StandardFonts.HelveticaBold);

  const margin = 40;
  const fontSize = 11;
  const lineHeight = 14;
  const pageWidth = 612; // US Letter width
  const pageHeight = 792; // US Letter height
  const textWidth = pageWidth - margin * 2;

  for (let i = 0; i < state.pages.length; i++) {
    const p = state.pages[i];
    const pdfPage = pdfDoc.addPage([pageWidth, pageHeight]);

    // Draw page header: "Page N of M"
    pdfPage.drawText(`Page ${p.pageNum} of ${state.pages.length}`, {
      x: margin,
      y: pageHeight - margin - fontSize,
      size: 12,
      font: boldFont,
      color: rgb(0, 0, 0),
    });

    // Split text into lines that fit the page width
    const lines = wrapText(p.text || '', font, fontSize, textWidth);
    let y = pageHeight - margin - fontSize - lineHeight - 4;

    for (const line of lines) {
      if (y < margin + lineHeight) {
        // Page overflow - start a new page
        const newPage = pdfDoc.addPage([pageWidth, pageHeight]);
        newPage.drawText(`Page ${p.pageNum} of ${state.pages.length} (continued)`, {
          x: margin,
          y: pageHeight - margin - fontSize,
          size: 12,
          font: boldFont,
          color: rgb(0, 0, 0),
        });
        y = pageHeight - margin - fontSize - lineHeight - 4;
        newPage.drawText(line, {
          x: margin,
          y,
          size: fontSize,
          font,
          color: rgb(0, 0, 0),
        });
      } else {
        pdfPage.drawText(line, {
          x: margin,
          y,
          size: fontSize,
          font,
          color: rgb(0, 0, 0),
        });
      }
      y -= lineHeight;
    }
  }

  state.generatedTextPdfBytes = await pdfDoc.save();
  const baseName = state.file ? state.file.name.replace(/\.[^/.]+$/, '') : 'document';
  state.generatedTextPdfName = `${baseName}_text.pdf`;
}

function wrapText(text, font, fontSize, maxWidth) {
  const words = text.split(/\s+/);
  const lines = [];
  let currentLine = '';

  for (const word of words) {
    const testLine = currentLine ? `${currentLine} ${word}` : word;
    const testWidth = font.widthOfTextAtSize(testLine, fontSize);
    if (testWidth > maxWidth && currentLine) {
      lines.push(currentLine);
      currentLine = word;
    } else {
      currentLine = testLine;
    }
  }

  if (currentLine) lines.push(currentLine);
  return lines;
}

// Progress Helpers
function showProgress(text, percent, sub) {
  progressText.textContent = text;
  progressBar.style.width = `${percent}%`;
  progressSub.textContent = sub;
  progressOverlay.classList.remove('hidden');
}

function updateProgress(text, percent, sub) {
  progressText.textContent = text;
  progressBar.style.width = `${percent}%`;
  progressSub.textContent = sub;
}

function hideProgress() {
  progressOverlay.classList.add('hidden');
  cancelOcrBtn.classList.add('hidden');
}

function resetApp() {
  state.file = null;
  state.fileType = null;
  state.pdfDoc = null;
  state.pages = [];
  state.currentPageIndex = 0;
  state.isProcessing = false;
  state.cancelled = false;
  state.generatedPdfBytes = null;
  state.generatedPdfName = '';

  fileInput.value = '';
  docInfo.classList.add('hidden');
  pageList.classList.add('hidden');
  pageList.innerHTML = '';
  ocrAllBtn.disabled = true;
  downloadPdfBtn.classList.add('hidden');
  clearBtn.disabled = true;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  canvas.width = 0;
  canvas.height = 0;
  textOverlay.innerHTML = '';
  emptyState.classList.remove('hidden');
  output.value = '';
  pageTitle.textContent = 'Page Text &amp; OCR Results';
  copyBtn.disabled = true;
  downloadTxtBtn.disabled = true;
  statusText.textContent = 'Ready';
  statusDetail.textContent = '';
}
