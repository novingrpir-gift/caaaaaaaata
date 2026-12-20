const pdfjsLib = window['pdfjs-dist/build/pdf'];
if (pdfjsLib && pdfjsLib.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

const PDF_PATH = 'assets/pdf/catalog.pdf'; 
const SETTINGS_STORAGE_KEY = 'catalog_settings_v1';
const DEFAULT_SETTINGS = {
    hotspotColor: '#39ff14',
    bgColor: '#5c6270'
};

let pageFlipInstance = null;
let globalPdfDoc = null; 
let currentScale = 1; 
let totalDomPages = 0; 
let sampleViewport = null;
let pageCache = []; 
let flashTimerInterval = null; 
let isCurrentModeSingle = false; 
let userSelectedMode = null; 
let renderQueuePromise = Promise.resolve();

const bgMusic = new Audio('assets/audio/bg-music.mp3');
bgMusic.loop = true; 
bgMusic.volume = 0.2; 
bgMusic.preload = 'none';
bgMusic.autoplay = false;
bgMusic.addEventListener('error', () => {});

function isIosDevice() {
    if (typeof window.__IS_IOS__ === 'boolean') return window.__IS_IOS__;
    const ua = navigator.userAgent || '';
    const platform = navigator.platform || '';
    return /iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function isMobileDevice() {
    const ua = navigator.userAgent || '';
    return isIosDevice() || window.innerWidth <= 768 || (/Android/i.test(ua) && window.innerWidth <= 900);
}

function getRenderScale() {
    if (isIosDevice()) return 1.0;
    if (!isMobileDevice()) return 1.5;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    return Math.max(1.0, Math.min(1.25, dpr));
}

function getMemoryWindowRadius() {
    if (isIosDevice()) return 1;
    if (isMobileDevice()) return 2;
    return Infinity;
}

function hexToRgbString(hex) {
    const clean = (hex || '').replace('#', '').trim();
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '57, 255, 20';
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `${r}, ${g}, ${b}`;
}

function adjustHexBrightness(hex, amount) {
    const clean = (hex || '').replace('#', '').trim();
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
    const clamp = (v) => Math.max(0, Math.min(255, v));
    const r = clamp(parseInt(clean.slice(0, 2), 16) + amount);
    const g = clamp(parseInt(clean.slice(2, 4), 16) + amount);
    const b = clamp(parseInt(clean.slice(4, 6), 16) + amount);
    return `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`;
}

function loadSettings() {
    try {
        const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
        if (!raw) return { ...DEFAULT_SETTINGS };
        const parsed = JSON.parse(raw);
        return {
            hotspotColor: parsed.hotspotColor || DEFAULT_SETTINGS.hotspotColor,
            bgColor: parsed.bgColor || DEFAULT_SETTINGS.bgColor
        };
    } catch (_) {
        return { ...DEFAULT_SETTINGS };
    }
}

function saveSettings(settings) {
    try {
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch (_) {}
}

function applySettings(settings) {
    const root = document.documentElement;
    const hotspotColor = settings.hotspotColor || DEFAULT_SETTINGS.hotspotColor;
    const bgColor = settings.bgColor || DEFAULT_SETTINGS.bgColor;

    root.style.setProperty('--hotspot-rgb', hexToRgbString(hotspotColor));
    root.style.setProperty('--bg-color', bgColor);
    root.style.setProperty('--bg-center', adjustHexBrightness(bgColor, 42));
    root.style.setProperty('--bg-edge', adjustHexBrightness(bgColor, -34));

    const hotspotInput = document.getElementById('setting-hotspot-color');
    const bgInput = document.getElementById('setting-bg-color');
    if (hotspotInput) hotspotInput.value = hotspotColor;
    if (bgInput) bgInput.value = bgColor;
}

function setupSettingsPanel() {
    const settingsDrawer = document.getElementById('settings-drawer');
    const btnToggleSettings = document.getElementById('btn-toggle-settings');
    const closeSettings = document.getElementById('close-settings');
    const hotspotInput = document.getElementById('setting-hotspot-color');
    const bgInput = document.getElementById('setting-bg-color');
    const resetBtn = document.getElementById('btn-reset-settings');

    let currentSettings = loadSettings();
    applySettings(currentSettings);

    if (btnToggleSettings && settingsDrawer) {
        btnToggleSettings.addEventListener('click', (e) => {
            e.stopPropagation();
            const drawer = document.getElementById('catalog-drawer');
            if (drawer) drawer.classList.remove('open');
            settingsDrawer.classList.toggle('open');
        });
    }

    if (closeSettings && settingsDrawer) {
        closeSettings.addEventListener('click', () => settingsDrawer.classList.remove('open'));
    }

    if (hotspotInput) {
        hotspotInput.addEventListener('input', (e) => {
            currentSettings = { ...currentSettings, hotspotColor: e.target.value };
            applySettings(currentSettings);
            saveSettings(currentSettings);
            flashAllHotspots();
        });
    }

    if (bgInput) {
        bgInput.addEventListener('input', (e) => {
            currentSettings = { ...currentSettings, bgColor: e.target.value };
            applySettings(currentSettings);
            saveSettings(currentSettings);
        });
    }

    if (resetBtn) {
        resetBtn.addEventListener('click', () => {
            currentSettings = { ...DEFAULT_SETTINGS };
            applySettings(currentSettings);
            saveSettings(currentSettings);
            flashAllHotspots();
        });
    }

    document.addEventListener('click', (e) => {
        if (
            settingsDrawer &&
            btnToggleSettings &&
            !settingsDrawer.contains(e.target) &&
            !btnToggleSettings.contains(e.target)
        ) {
            settingsDrawer.classList.remove('open');
        }
    });
}

function setResponsiveDimensions(isSingle) {
    if (!sampleViewport) return;
    
    const shadowContainer = document.getElementById('shadow-container');
    const flipbookContainer = document.getElementById('flipbook');
    if (!shadowContainer) return;

    const pageW = sampleViewport.width;
    const pageH = sampleViewport.height;

    const targetRatio = isSingle ? (pageW / pageH) : ((pageW * 2) / pageH);
    const isMobile = isMobileDevice();
    
    const viewW = window.innerWidth || document.documentElement.clientWidth;
    const viewH = window.innerHeight || document.documentElement.clientHeight;

    const availableW = viewW * (isMobile ? 0.92 : 0.85);
    const availableH = viewH * (isMobile ? 0.66 : 0.75); 
    const availableRatio = availableW / availableH;

    let finalW, finalH;

    if (targetRatio > availableRatio) {
        finalW = availableW;
        finalH = availableW / targetRatio;
    } else {
        finalH = availableH;
        finalW = availableH * targetRatio;
    }

    shadowContainer.style.width = `${Math.round(finalW)}px`;
    shadowContainer.style.height = `${Math.round(finalH)}px`;
    
    if (flipbookContainer) {
        flipbookContainer.style.width = `${Math.round(finalW)}px`;
        flipbookContainer.style.height = `${Math.round(finalH)}px`;
    }

    void shadowContainer.offsetHeight;
    if (flipbookContainer) void flipbookContainer.offsetHeight;
}

function releaseCanvas(cacheObj) {
    if (!cacheObj || !cacheObj.canvas || !cacheObj.rendered) return;
    try {
        const ctx = cacheObj.canvas.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, cacheObj.canvas.width, cacheObj.canvas.height);
        cacheObj.canvas.width = 0;
        cacheObj.canvas.height = 0;
    } catch (_) {}
    cacheObj.rendered = false;
}

async function renderCachePage(cacheObj) {
    if (!cacheObj || !cacheObj.pdfPageNumber || !globalPdfDoc || !cacheObj.canvas) return;
    if (cacheObj.rendered) return;

    const renderScale = getRenderScale();
    const page = await globalPdfDoc.getPage(cacheObj.pdfPageNumber);
    const pageViewport = page.getViewport({ scale: renderScale });

    const canvas = cacheObj.canvas;
    const ctx = canvas.getContext('2d', { willReadFrequently: false });
    ctx.imageSmoothingEnabled = true;
    canvas.width = Math.round(pageViewport.width);
    canvas.height = Math.round(pageViewport.height);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';

    await page.render({ canvasContext: ctx, viewport: pageViewport }).promise;

    if (!cacheObj.hotspotsBuilt) {
        try {
            const annotations = await page.getAnnotations();
            const hotspots = [];
            annotations.forEach(annot => {
                if (annot.subtype === 'Link' || annot.subtype === 'Widget') {
                    const el = createHotspotElement(annot, pageViewport);
                    if (el) {
                        hotspots.push(el);
                    }
                }
            });
            cacheObj.hotspots = hotspots;
            cacheObj.hotspotsBuilt = true;
        } catch (annotErr) {
            console.warn(`خطا در خواندن لینک‌های صفحه ${cacheObj.pdfPageNumber}:`, annotErr);
            cacheObj.hotspotsBuilt = true;
        }
    }

    if (cacheObj.pageDiv && cacheObj.hotspots && cacheObj.hotspots.length > 0) {
        cacheObj.hotspots.forEach(el => {
            if (el.parentNode !== cacheObj.pageDiv) {
                cacheObj.pageDiv.appendChild(el);
            }
        });
    }

    cacheObj.rendered = true;
}

function syncMemoryWindow(centerDomIndex) {
    const radius = getMemoryWindowRadius();
    if (!Number.isFinite(radius) || pageCache.length === 0) return;

    const clampedCenter = Math.max(0, Math.min(pageCache.length - 1, centerDomIndex || 0));

    renderQueuePromise = renderQueuePromise.then(async () => {
        for (let i = 0; i < pageCache.length; i++) {
            const obj = pageCache[i];
            if (!obj || !obj.pdfPageNumber) continue;

            const distance = Math.abs(i - clampedCenter);
            if (distance <= radius) {
                if (!obj.rendered) {
                    try {
                        await renderCachePage(obj);
                    } catch (err) {
                        console.warn(`خطا در رندر تنبل صفحه ${obj.pdfPageNumber}:`, err);
                    }
                }
            } else if (obj.rendered) {
                releaseCanvas(obj);
            }
        }
    });
}

function updateProgress(e) {
    if (!pageFlipInstance || totalDomPages <= 0) return;
    let currentIdx = e && typeof e.data === 'number' ? e.data : pageFlipInstance.getCurrentPageIndex();
    let persianPageNumber = Math.max(1, totalDomPages - currentIdx);
    const currentPageEl = document.getElementById('current-page');
    if (currentPageEl) currentPageEl.textContent = persianPageNumber;
    
    const barEl = document.getElementById('page-progress-bar');
    if (barEl && totalDomPages > 1) {
        const progressPercent = ((totalDomPages - 1 - currentIdx) / (totalDomPages - 1)) * 100;
        barEl.style.width = `${progressPercent}%`;
    }

    syncMemoryWindow(currentIdx);
    resetFlashTimer();
}

async function init() {
    const loadingEl = document.getElementById('loading');
    const loadingTextEl = document.getElementById('loading-text');

    try {
        if (!pdfjsLib) {
            throw new Error('کتابخانه PDF.js بارگذاری نشد.');
        }

        const loadingTask = pdfjsLib.getDocument(PDF_PATH);
        globalPdfDoc = await loadingTask.promise;
        const totalPages = globalPdfDoc.numPages;
        
        const flipbookContainer = document.getElementById('flipbook');
        if (!flipbookContainer) {
            throw new Error('کانتینر flipbook پیدا نشد.');
        }

        const renderScale = getRenderScale();
        const samplePage = await globalPdfDoc.getPage(1);
        sampleViewport = samplePage.getViewport({ scale: renderScale });

        isCurrentModeSingle = isMobileDevice();
        
        const shadowContainer = document.getElementById('shadow-container');
        setResponsiveDimensions(isCurrentModeSingle);
        
        if (shadowContainer) {
            if (isCurrentModeSingle) {
                shadowContainer.classList.add('is-single-mode');
            } else {
                shadowContainer.classList.remove('is-single-mode');
            }
        }

        const radius = getMemoryWindowRadius();
        const initialStartPdfPage = totalPages;
        let orderedEntries = [];

        for (let i = 1; i <= totalPages; i++) {
            const pageDiv = document.createElement('div');
            pageDiv.className = 'page';
            pageDiv.style.position = 'relative';
            pageDiv.style.overflow = 'hidden';
            pageDiv.style.backgroundColor = '#fff';
            pageDiv.dataset.pdfPage = String(i);

            const canvas = document.createElement('canvas');
            canvas.style.width = '100%';
            canvas.style.height = '100%';
            canvas.style.display = 'block';
            pageDiv.appendChild(canvas);

            const cacheObj = {
                pdfPageNumber: i,
                pageDiv: pageDiv,
                canvas: canvas,
                hotspots: [],
                hotspotsBuilt: false,
                rendered: false
            };

            orderedEntries.push(cacheObj);
        }

        if (orderedEntries.length % 2 !== 0) {
            const blankDiv = document.createElement('div');
            blankDiv.className = 'page';
            blankDiv.style.backgroundColor = '#fff';
            orderedEntries.push({
                pdfPageNumber: null,
                pageDiv: blankDiv,
                canvas: null,
                hotspots: [],
                hotspotsBuilt: true,
                rendered: true
            });
        }

        totalDomPages = orderedEntries.length;
        orderedEntries.reverse();
        pageCache = orderedEntries;

        const initialDomIndex = totalDomPages - 1;

        for (let idx = 0; idx < pageCache.length; idx++) {
            const obj = pageCache[idx];
            if (!obj.pdfPageNumber) continue;

            const shouldRenderNow = !Number.isFinite(radius) || Math.abs(idx - initialDomIndex) <= radius;
            if (shouldRenderNow) {
                if (loadingTextEl) {
                    loadingTextEl.textContent = `در حال بارگذاری صفحه ${obj.pdfPageNumber} از ${totalPages}...`;
                }
                await renderCachePage(obj);
            }
        }

        flipbookContainer.innerHTML = '';
        pageCache.forEach(obj => flipbookContainer.appendChild(obj.pageDiv));

        if (loadingEl) loadingEl.style.display = 'none';
        const totalPagesEl = document.getElementById('total-pages');
        if (totalPagesEl) totalPagesEl.textContent = totalDomPages;

        const exactContainerW = flipbookContainer.clientWidth || (shadowContainer ? shadowContainer.clientWidth : 320);
        const dynamicMinWidth = isCurrentModeSingle ? Math.max(80, exactContainerW * 0.6) : Math.max(80, exactContainerW * 0.3);

        pageFlipInstance = new St.PageFlip(flipbookContainer, {
            width: sampleViewport.width,
            height: sampleViewport.height,
            size: "stretch", 
            minWidth: dynamicMinWidth, 
            maxWidth: 5000,
            minHeight: 50, 
            maxHeight: 5000,
            showCover: true,
            usePortrait: isCurrentModeSingle, 
            flippingTime: isCurrentModeSingle ? 700 : 400, 
            drawShadow: !isIosDevice(), 
            maxShadowOpacity: isIosDevice() ? 0 : 0.3,
            startPage: initialDomIndex 
        });

        pageFlipInstance.loadFromHTML(document.querySelectorAll('.page'));
        pageFlipInstance.on('flip', updateProgress);
        updateProgress();

        setupControllers();

    } catch (error) {
        console.error("خطا در بارگذاری کاتالوگ:", error);
        if (loadingEl) loadingEl.style.display = 'flex';
        if (loadingTextEl) {
            loadingTextEl.textContent = `خطا در بارگذاری کاتالوگ: ${error.message || 'خطای نامشخص'}`;
        }
    }
}

function flipToPageSequentially(internalTargetIndex) {
    if (!pageFlipInstance) return;
    syncMemoryWindow(internalTargetIndex);
    pageFlipInstance.turnToPage(internalTargetIndex);
}

function createHotspotElement(annot, viewport) {
    if (!annot.rect) return null;
    const rect = viewport.convertToViewportRectangle(annot.rect);
    const x = Math.min(rect[0], rect[2]);
    const y = Math.min(rect[1], rect[3]);
    const width = Math.abs(rect[2] - rect[0]);
    const height = Math.abs(rect[3] - rect[1]);

    let targetUrl = annot.url;
    let targetDest = annot.dest;

    if (!targetUrl && !targetDest && annot.actions) {
        const actionsList = annot.actions['Mouse Up'] || annot.actions['Action'] || [];
        for (let a of actionsList) {
            if (a.action === 'URI') targetUrl = a.uri || a.url;
            if (a.action === 'GoTo') targetDest = a.dest;
        }
    }

    if (targetUrl) {
        let cleanUrl = targetUrl.toLowerCase().trim();
        const urlParts = cleanUrl.split('/');
        let fileName = urlParts[urlParts.length - 1].split('?')[0].split('#')[0]; 

        if (fileName.endsWith('.gif')) {
            const gifImg = document.createElement('img');
            gifImg.src = `assets/img/${fileName}`;
            setElementStyle(gifImg, x, y, width, height, viewport);
            gifImg.style.objectFit = 'contain';
            gifImg.style.pointerEvents = 'none';
            gifImg.style.zIndex = '90';
            return gifImg;
        }
        if (fileName.endsWith('.mp4') || fileName.endsWith('.webm')) {
            const videoEl = document.createElement('video');
            videoEl.preload = 'none';
            videoEl.autoplay = false;
            videoEl.controls = true;
            videoEl.playsInline = true;
            videoEl.dataset.src = `assets/media/${fileName}`;
            if (!isMobileDevice()) {
                videoEl.src = videoEl.dataset.src;
            } else {
                const attachSrcOnce = () => {
                    if (!videoEl.src && videoEl.dataset.src) {
                        videoEl.src = videoEl.dataset.src;
                    }
                };
                videoEl.addEventListener('click', attachSrcOnce, { once: true });
                videoEl.addEventListener('touchstart', attachSrcOnce, { once: true, passive: true });
            }
            setElementStyle(videoEl, x, y, width, height, viewport);
            videoEl.style.objectFit = 'cover';
            videoEl.style.borderRadius = '6px';
            videoEl.style.zIndex = '95';
            videoEl.addEventListener('mousedown', (e) => e.stopPropagation());
            videoEl.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
            return videoEl;
        }
        if (fileName.endsWith('.mp3') || fileName.endsWith('.wav')) {
            const audioEl = document.createElement('audio');
            audioEl.preload = 'none';
            audioEl.autoplay = false;
            audioEl.controls = true;
            audioEl.dataset.src = `assets/media/${fileName}`;
            if (!isMobileDevice()) {
                audioEl.src = audioEl.dataset.src;
            } else {
                const attachAudioOnce = () => {
                    if (!audioEl.src && audioEl.dataset.src) {
                        audioEl.src = audioEl.dataset.src;
                    }
                };
                audioEl.addEventListener('click', attachAudioOnce, { once: true });
                audioEl.addEventListener('touchstart', attachAudioOnce, { once: true, passive: true });
            }
            setElementStyle(audioEl, x, y, width, height, viewport);
            audioEl.style.zIndex = '95';
            audioEl.addEventListener('mousedown', (e) => e.stopPropagation());
            audioEl.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
            return audioEl;
        }
        if (cleanUrl.includes('aparat.com')) {
            const iframeEl = document.createElement('iframe');
            iframeEl.loading = 'lazy';
            iframeEl.src = `https://www.aparat.com/embed/phhrkq2?data[responsive]=yes&titleShow=true`;
            iframeEl.setAttribute('allowFullScreen', 'true');
            setElementStyle(iframeEl, x, y, width, height, viewport);
            iframeEl.style.border = 'none';
            iframeEl.style.borderRadius = '8px';
            iframeEl.style.zIndex = '95';
            iframeEl.addEventListener('mousedown', (e) => e.stopPropagation());
            iframeEl.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
            return iframeEl;
        }
    }

    const btn = document.createElement('a');
    btn.className = 'pdf-hotspot'; 
    setElementStyle(btn, x, y, width, height, viewport);
    btn.style.zIndex = '100';

    const preventFlip = (e) => e.stopPropagation();
    btn.addEventListener('mousedown', preventFlip);
    btn.addEventListener('touchstart', preventFlip, { passive: true });

    if (targetUrl) {
        btn.href = targetUrl;
        btn.target = '_blank';
        btn.rel = 'noopener noreferrer';
    } else if (targetDest) {
        btn.addEventListener('click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            let destArray = typeof targetDest === 'string' ? await globalPdfDoc.getDestination(targetDest) : targetDest;
            if (destArray && destArray[0]) {
                const pdfPageIndex = await globalPdfDoc.getPageIndex(destArray[0]);
                const internalTargetIndex = totalDomPages - 1 - pdfPageIndex;
                flipToPageSequentially(internalTargetIndex);
            }
        });
    }
    return btn;
}

function setElementStyle(el, x, y, width, height, viewport) {
    el.style.position = 'absolute';
    el.style.left = `${(x / viewport.width) * 100}%`;
    el.style.top = `${(y / viewport.height) * 100}%`;
    el.style.width = `${(width / viewport.width) * 100}%`;
    el.style.height = `${(height / viewport.height) * 100}%`;
}

function switchMode(isSingle) {
    if (!pageFlipInstance) return;
    if (isCurrentModeSingle === isSingle) return;

    isCurrentModeSingle = isSingle; 
    const loadingEl = document.getElementById('loading');
    const loadingText = document.getElementById('loading-text');
    if (loadingText) loadingText.textContent = isSingle ? 'در حال ایجاد قاب تک‌صفحه...' : 'در حال ایجاد قاب دو‌صفحه...';
    if (loadingEl) loadingEl.style.display = 'flex';

    setTimeout(async () => {
        try {
            let currentPage = pageFlipInstance.getCurrentPageIndex();
            
            if (pageFlipInstance) {
                pageFlipInstance.destroy();
                pageFlipInstance = null;
            }

            const shadowContainer = document.getElementById('shadow-container');
            let flipbookContainer = document.getElementById('flipbook');
            
            if (!flipbookContainer && shadowContainer) {
                flipbookContainer = document.createElement('div');
                flipbookContainer.id = 'flipbook';
                const spine = document.getElementById('spine-shadow');
                shadowContainer.insertBefore(flipbookContainer, spine);
            } else if (flipbookContainer) {
                flipbookContainer.innerHTML = ''; 
            }

            const radius = getMemoryWindowRadius();
            for (let i = 0; i < pageCache.length; i++) {
                const cacheObj = pageCache[i];
                if (!cacheObj.pdfPageNumber) continue;
                const shouldRender = !Number.isFinite(radius) || Math.abs(i - currentPage) <= radius;
                if (shouldRender && !cacheObj.rendered) {
                    await renderCachePage(cacheObj);
                } else if (!shouldRender && cacheObj.rendered) {
                    releaseCanvas(cacheObj);
                }
                flipbookContainer.appendChild(cacheObj.pageDiv);
            }

            setResponsiveDimensions(isSingle);

            if (shadowContainer) {
                if (isSingle) {
                    shadowContainer.classList.add('is-single-mode'); 
                } else {
                    shadowContainer.classList.remove('is-single-mode'); 
                }
            }

            const exactContainerW = flipbookContainer.clientWidth || (shadowContainer ? shadowContainer.clientWidth : 320);
            const dynamicMinWidth = isSingle ? Math.max(80, exactContainerW * 0.6) : Math.max(80, exactContainerW * 0.3);

            pageFlipInstance = new St.PageFlip(flipbookContainer, {
                width: sampleViewport.width,
                height: sampleViewport.height,
                size: "stretch", 
                minWidth: dynamicMinWidth, 
                maxWidth: 5000,
                minHeight: 50,
                maxHeight: 5000,
                showCover: true,
                usePortrait: isSingle, 
                flippingTime: isSingle ? 700 : 400, 
                drawShadow: !isIosDevice(), 
                maxShadowOpacity: isIosDevice() ? 0 : 0.3,
                startPage: currentPage 
            });

            pageFlipInstance.loadFromHTML(document.querySelectorAll('.page'));
            pageFlipInstance.on('flip', updateProgress);
            updateProgress();

            currentScale = 1; 
            if (shadowContainer) shadowContainer.style.transform = `scale(1)`;

        } catch (err) {
            console.error("خطا در بازسازی حالت:", err);
        } finally {
            setTimeout(() => {
                if (loadingEl) loadingEl.style.display = 'none';
            }, 250);
        }
    }, 50);
}

function setupControllers() {
    const shadowContainer = document.getElementById('shadow-container');

    const goNext = () => { if (pageFlipInstance) pageFlipInstance.flipPrev(); };
    const goPrev = () => { if (pageFlipInstance) pageFlipInstance.flipNext(); };

    const sideNext = document.getElementById('side-next');
    const sidePrev = document.getElementById('side-prev');
    if (sideNext) sideNext.addEventListener('click', goNext);
    if (sidePrev) sidePrev.addEventListener('click', goPrev);

    const zoomIn = document.getElementById('btn-zoom-in');
    const zoomOut = document.getElementById('btn-zoom-out');
    if (zoomIn && shadowContainer) {
        zoomIn.addEventListener('click', () => {
            if (currentScale < 2.5) {
                currentScale += 0.15;
                shadowContainer.style.transform = `scale(${currentScale})`;
            }
        });
    }
    if (zoomOut && shadowContainer) {
        zoomOut.addEventListener('click', () => {
            if (currentScale > 0.4) {
                currentScale -= 0.15;
                shadowContainer.style.transform = `scale(${currentScale})`;
            }
        });
    }

    const btnSingle = document.getElementById('btn-single');
    const btnDouble = document.getElementById('btn-double');
    if (btnSingle) {
        btnSingle.addEventListener('click', () => {
            userSelectedMode = true;
            switchMode(true);
        });
    }
    if (btnDouble) {
        btnDouble.addEventListener('click', () => {
            userSelectedMode = false;
            switchMode(false);
        });
    }

    const btnSound = document.getElementById('btn-sound');
    if (btnSound) {
        btnSound.addEventListener('click', () => {
            if (bgMusic.paused) {
                bgMusic.play().then(() => {
                    btnSound.textContent = '🔊';
                }).catch(() => {});
            } else {
                bgMusic.pause();
                btnSound.textContent = '🔇'; 
            }
        });
    }

    const drawer = document.getElementById('catalog-drawer');
    const settingsDrawer = document.getElementById('settings-drawer');
    const btnToggleDrawer = document.getElementById('btn-toggle-drawer');
    const closeDrawer = document.getElementById('close-drawer');

    if (btnToggleDrawer && drawer) {
        btnToggleDrawer.addEventListener('click', (e) => {
            e.stopPropagation();
            if (settingsDrawer) settingsDrawer.classList.remove('open');
            drawer.classList.add('open');
        });
    }
    if (closeDrawer && drawer) {
        closeDrawer.addEventListener('click', () => drawer.classList.remove('open'));
    }
    
    document.addEventListener('click', (e) => {
        if (drawer && btnToggleDrawer && !drawer.contains(e.target) && !btnToggleDrawer.contains(e.target)) {
            drawer.classList.remove('open');
        }
    });

    const handleResize = () => {
        clearTimeout(window.resizeTimer);
        window.resizeTimer = setTimeout(() => {
            const targetMode = userSelectedMode !== null ? userSelectedMode : isMobileDevice();
            
            if (targetMode !== isCurrentModeSingle) {
                switchMode(targetMode);
            } else {
                setResponsiveDimensions(targetMode);
                if (pageFlipInstance) {
                    const flipEl = document.getElementById('flipbook');
                    const exactContainerW = (flipEl && flipEl.clientWidth) || (shadowContainer && shadowContainer.clientWidth) || 320;
                    const dynamicMinWidth = targetMode ? Math.max(80, exactContainerW * 0.6) : Math.max(80, exactContainerW * 0.3);
                    const settings = pageFlipInstance.getSettings ? pageFlipInstance.getSettings() : null;
                    if (settings) settings.minWidth = dynamicMinWidth;
                    if (typeof pageFlipInstance.update === 'function') pageFlipInstance.update(); 
                }
            }
        }, 250);
    };

    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', () => setTimeout(handleResize, 300));
}

function flashAllHotspots() {
    const hotspots = document.querySelectorAll('.pdf-hotspot');
    if (hotspots.length === 0) return;

    hotspots.forEach(el => el.classList.add('flash-active'));
    
    setTimeout(() => {
        hotspots.forEach(el => el.classList.remove('flash-active'));
    }, 800); 
}

function resetFlashTimer() {
    if (flashTimerInterval) {
        clearInterval(flashTimerInterval);
    }
    setTimeout(flashAllHotspots, 400);
    flashTimerInterval = setInterval(flashAllHotspots, 10000);
}

document.addEventListener("DOMContentLoaded", () => {
    setupSettingsPanel();
    init();
});