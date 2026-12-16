(() => {
    const initialized = new WeakSet();
    const grids = new Set();
    const gridTravel = new WeakMap();
    const descriptors = [];
    const reservedIds = new Set(Array.from(document.querySelectorAll('[id]'), element => element.id));
    let active = null;
    let lastPointer = null;
    let listenersInstalled = false;
    let normalTextObserver = null;
    let normalTextFallbackInstalled = false;
    let fontListenerInstalled = false;
    const mobileQuery = window.matchMedia('(max-width: 768px)');
    const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce), (max-width: 768px)');
    let reducedMotion = reducedMotionQuery.matches;
    let mobile = mobileQuery.matches;
    let backdrop = null;
    let closing = null;
    let idCounter = 0;

    function uniqueId(prefix) {
        let id;
        do { id = `${prefix}-${++idCounter}`; } while (reservedIds.has(id) || document.getElementById(id));
        reservedIds.add(id);
        return id;
    }

    function stableRect(element, grid) {
        const rect = element.getBoundingClientRect();
        const travel = gridTravel.get(grid) || { tx: 0, ty: 0 };
        // Undo this grid's visual translation so geometric hit testing stays stable.
        return { left: rect.left - travel.tx, right: rect.right - travel.tx,
            top: rect.top - travel.ty, bottom: rect.bottom - travel.ty,
            width: rect.width, height: rect.height };
    }

    function isInside(rect, point) {
        return rect.width > 0 && rect.height > 0 && rect.left <= point.x && point.x < rect.right &&
            rect.top <= point.y && point.y < rect.bottom;
    }

    function findHoveredGrid(point) {
        for (const grid of grids) {
            if (grid.isConnected && isInside(stableRect(grid, grid), point)) return grid;
        }
        return null;
    }

    function findHoveredTile(point) {
        return descriptors.find(({ tile, grid }) => tile.isConnected &&
            isInside(stableRect(tile, grid), point)) || null;
    }

    function updateGridTravel(point) {
        const hoveredGrid = point ? findHoveredGrid(point) : null;
        for (const grid of grids) {
            const previous = gridTravel.get(grid) || { tx: 0, ty: 0 };
            const rect = stableRect(grid, grid);
            const max = Number.parseFloat(getComputedStyle(grid).getPropertyValue('--grid-travel').trim()) || 0;
            // Map pointer position to inverse travel, bounded by the CSS travel amount.
            const tx = grid === hoveredGrid ? (1 - (point.x - rect.left) / rect.width * 2) * max : 0;
            const ty = grid === hoveredGrid ? (1 - (point.y - rect.top) / rect.height * 2) * max : 0;
            if (tx !== previous.tx || ty !== previous.ty) {
                grid.style.transform = tx || ty ? `translate(${tx}px, ${ty}px)` : '';
                gridTravel.set(grid, { tx, ty });
            }
        }
    }

    /* Historical randomized layout retained for reference.
    function buildGroup(groupTiles, axis, root = false) {
        if (groupTiles.length === 1) return groupTiles[0].tile;
        let sizes;
        if (root && groupTiles.length >= 3) {
            // Root singleton branches prevent equal-sized top-level regions from creating a symmetric mosaic.
            const count = groupTiles.length;
            const arity = count === 3 || Math.random() < 0.5 ? 2 : 3;
            const atStart = Math.random() < 0.5;
            sizes = arity === 2
                ? (atStart ? [1, count - 1] : [count - 1, 1])
                : (atStart ? [1, 1, count - 2] : [count - 2, 1, 1]);
        } else {
            // Random contiguous 2/3-way slices retain tile order and alternate split axes.
            const arity = groupTiles.length >= 3 && Math.random() < 0.5 ? 3 : 2;
            const cuts = [];
            while (cuts.length < arity - 1) {
                const cut = 1 + Math.floor(Math.random() * (groupTiles.length - 1));
                if (!cuts.includes(cut)) cuts.push(cut);
            }
            cuts.sort((a, b) => a - b);
            cuts.push(groupTiles.length);
            sizes = [];
            let previous = 0;
            for (const end of cuts) {
                sizes.push(end - previous);
                previous = end;
            }
        }
        const group = document.createElement('div');
        group.className = `tile-group--${axis}`;
        let start = 0;
        for (const size of sizes) {
            group.appendChild(buildGroup(groupTiles.slice(start, start + size),
                axis === 'horizontal' ? 'vertical' : 'horizontal'));
            start += size;
        }
        return group;
    }

    */

    function buildPresetGroup(groupTiles) {
        const tile = index => groupTiles[index].tile;
        const group = (axis, children) => {
            const element = document.createElement('div');
            element.className = `tile-group--${axis}`;
            element.append(...children);
            return element;
        };
        const verticalList = tiles => tiles.length === 1
            ? tiles[0]
            : group('vertical', tiles);

        if (groupTiles.length === 6) {
            return group('vertical', [
                group('horizontal', [tile(0), group('vertical', [tile(1), tile(2)])]),
                group('horizontal', [group('vertical', [tile(3), tile(4)]), tile(5)])
            ]);
        }
        return verticalList(groupTiles.map(({ tile: item }) => item));
    }
    // Measure unclamped text in the fixed normal box, then clamp only to its available line slots.
    function fitNormalText(descriptor) {
        const { tile, normal } = descriptor;
        if (!tile.isConnected || !normal || !normal.isConnected) return;
        const heading = normal.querySelector(':scope > h2');
        const summary = normal.querySelector(':scope > p');
        if (!heading || !summary) return;

        const previous = {
            title: normal.style.getPropertyValue('--title-lines'),
            summary: normal.style.getPropertyValue('--summary-lines'),
            titlePriority: normal.style.getPropertyPriority('--title-lines'),
            summaryPriority: normal.style.getPropertyPriority('--summary-lines'),
            headingHidden: heading.classList.contains('normal-text-hidden'),
            summaryHidden: summary.classList.contains('normal-text-hidden')
        };
        const restore = () => {
            if (previous.title) normal.style.setProperty('--title-lines', previous.title, previous.titlePriority);
            else normal.style.removeProperty('--title-lines');
            if (previous.summary) normal.style.setProperty('--summary-lines', previous.summary, previous.summaryPriority);
            else normal.style.removeProperty('--summary-lines');
            heading.classList.toggle('normal-text-hidden', previous.headingHidden);
            summary.classList.toggle('normal-text-hidden', previous.summaryHidden);
        };
        try {
            heading.classList.remove('normal-text-hidden');
            summary.classList.remove('normal-text-hidden');
            normal.style.setProperty('--title-lines', 'none');
            normal.style.setProperty('--summary-lines', 'none');
            const boxHeight = normal.clientHeight;
            const titleLine = Number.parseFloat(getComputedStyle(heading).lineHeight);
            const summaryLine = Number.parseFloat(getComputedStyle(summary).lineHeight);
            const titleHeight = heading.getBoundingClientRect().height;
            if (![boxHeight, titleLine, summaryLine, titleHeight].every(Number.isFinite) ||
                boxHeight <= 0 || titleLine <= 0 || summaryLine <= 0) { restore(); return; }

            const titleSlots = Math.floor(boxHeight / titleLine);
            if (titleHeight > boxHeight) {
                if (titleSlots > 0) normal.style.setProperty('--title-lines', String(titleSlots));
                else heading.classList.add('normal-text-hidden');
            }
            const paragraphTop = summary.getBoundingClientRect().top - normal.getBoundingClientRect().top;
            const available = boxHeight - paragraphTop;
            const summaryHeight = summary.getBoundingClientRect().height;
            if (![paragraphTop, available, summaryHeight].every(Number.isFinite)) { restore(); return; }
            if (available < 0) {
                summary.classList.add('normal-text-hidden');
                return;
            }
            if (summaryHeight > available) {
                const summarySlots = Math.floor(available / summaryLine);
                if (summarySlots > 0) normal.style.setProperty('--summary-lines', String(summarySlots));
                else summary.classList.add('normal-text-hidden');
            }
        } catch (_) {
            restore();
        }
    }

    function watchNormalText(descriptor) {
        if (descriptor.tile.querySelector('.normal[data-content-sized]')) return;
        fitNormalText(descriptor);
        if ('ResizeObserver' in window) {
            if (!normalTextObserver) normalTextObserver = new ResizeObserver(entries => {
                for (const entry of entries) {
                    const descriptor = descriptors.find(item => item.tile === entry.target);
                    if (descriptor) fitNormalText(descriptor);
                }
            });
            normalTextObserver.observe(descriptor.tile);
        } else if (!normalTextFallbackInstalled) {
            normalTextFallbackInstalled = true;
            window.addEventListener('resize', () => descriptors.forEach(fitNormalText));
        }
        if (document.fonts && !fontListenerInstalled) {
            fontListenerInstalled = true;
            document.fonts.ready.then(() => descriptors.forEach(fitNormalText));
            document.fonts.addEventListener('loadingdone', () => descriptors.forEach(fitNormalText));
        }
    }

    function closeTile(descriptor) {
        descriptor.tile.classList.remove('is-open', 'is-measuring');
        descriptor.panel.style.removeProperty('width');
        descriptor.panel.style.removeProperty('height');
        descriptor.panel.style.removeProperty('transform');
    }

    function fitPanel(descriptor, rect) {
        const { tile, panel } = descriptor;
        tile.classList.add('is-measuring');
        let scale = 1.5;
        let fits = false;
        for (let attempt = 0; attempt < 24; attempt++, scale *= 1.35) {
            const width = rect.width * scale;
            const height = rect.height * scale;
            if (!Number.isFinite(width) || !Number.isFinite(height)) break;
            panel.style.width = `${width}px`;
            panel.style.height = `${height}px`;
            if (panel.scrollWidth <= panel.clientWidth && panel.scrollHeight <= panel.clientHeight) {
                fits = true;
                break;
            }
        }
        tile.classList.remove('is-measuring');
        return fits;
    }

    function refitTile(descriptor) {
        const rect = stableRect(descriptor.tile, descriptor.grid);
        return rect.width > 0 && rect.height > 0 && fitPanel(descriptor, rect);
    }

    function panTile(descriptor, point) {
        const { tile, grid, panel } = descriptor;
        if (!tile.classList.contains('is-open')) return;
        const rect = stableRect(tile, grid);
        if (!isInside(rect, point)) return;
        // Normalize against the stable tile, then compensate for grid translation.
        const nx = (point.x - rect.left) / rect.width;
        const ny = (point.y - rect.top) / rect.height;
        const { tx, ty } = gridTravel.get(grid) || { tx: 0, ty: 0 };
        panel.style.transform = `translate(${-nx * (panel.offsetWidth - rect.width) - tx}px, ${-ny * (panel.offsetHeight - rect.height) - ty}px)`;
    }

    function openDesktopTile(descriptor, point) {
        if (mobile) return false;
        if (!refitTile(descriptor)) { closeTile(descriptor); return false; }
        descriptor.tile.classList.add('is-open');
        panTile(descriptor, point);
        return true;
    }

    function removeBackdrop() {
        if (backdrop) backdrop.remove();
        backdrop = null;
    }

    function finishClose(descriptor = closing) {
        if (!descriptor || closing !== descriptor) return;
        clearTimeout(descriptor.closeTimer);
        descriptor.tile.classList.remove('is-open', 'is-closing');
        descriptor.panel.inert = false;
        closeTile(descriptor);
        if (closing === descriptor) closing = null;
        removeBackdrop();
    }

    function closeActive(restoreFocus = false, immediate = false) {
        if (!active) return;
        const previous = active;
        active = null;
        if (mobile) {
            previous.trigger.setAttribute('aria-expanded', 'false');
            previous.panel.removeAttribute('role');
            previous.panel.removeAttribute('aria-labelledby');
        }
        if (mobile && !immediate && !reducedMotion) {
            closing = previous;
            previous.tile.classList.add('is-closing');
            previous.panel.inert = true;
            previous.closeTimer = setTimeout(() => finishClose(previous), 320);
        } else {
            previous.panel.inert = false;
            closeTile(previous);
            removeBackdrop();
        }
        if (restoreFocus) previous.trigger.focus();
    }

    function updateTriggerMode(descriptor) {
        const { trigger, panel, tile, authoredTriggerAttrs } = descriptor;
        if (mobile) {
            if (trigger === descriptor.normal) trigger.setAttribute('tabindex', '0');
            trigger.setAttribute('role', 'button');
            trigger.setAttribute('aria-controls', panel.id);
            trigger.setAttribute('aria-haspopup', 'dialog');
            trigger.setAttribute('aria-expanded', tile.classList.contains('is-open') ? 'true' : 'false');
        } else {
            for (const [name, value] of Object.entries(authoredTriggerAttrs)) {
                if (value === null) trigger.removeAttribute(name); else trigger.setAttribute(name, value);
            }
        }
    }

    function openMobileTile(descriptor) {
        if (!mobile || active === descriptor) return;
        closeActive(false, true);
        if (closing) finishClose(closing);
        active = descriptor;
        descriptor.tile.classList.add('is-open');
        descriptor.trigger.setAttribute('aria-expanded', 'true');
        const heading = descriptor.panel.querySelector('h2');
        if (heading) descriptor.panel.setAttribute('aria-labelledby', heading.id);
        descriptor.panel.setAttribute('role', 'dialog');
        if (!backdrop) {
            backdrop = document.createElement('div');
            backdrop.className = 'tile-backdrop';
            backdrop.addEventListener('click', () => closeActive(true));
            document.body.appendChild(backdrop);
        }
        descriptor.closeButton.focus();
    }

    function syncMode() {
        const nextMobile = mobileQuery.matches;
        if (nextMobile === mobile) return;
        const focusWasInPanel = active && active.panel.contains(document.activeElement);
        const focusTarget = active && active.trigger;
        closeActive(false, true);
        if (closing) finishClose(closing);
        mobile = nextMobile;
        for (const descriptor of descriptors) updateTriggerMode(descriptor);
        if (focusWasInPanel) {
            if (mobile && focusTarget && focusTarget.isConnected) focusTarget.focus();
            else if (!mobile && document.activeElement !== document.body) {
                document.activeElement.blur();
                document.body.focus();
            }
        }
        lastPointer = null;
        for (const grid of grids) {
            grid.style.removeProperty('transform');
            gridTravel.set(grid, { tx: 0, ty: 0 });
        }
        for (const descriptor of descriptors) closeTile(descriptor);
        if (!mobile) removeBackdrop();
    }

    function syncPointer(point) {
        syncMode();
        if (mobile) return;
        lastPointer = point;
        updateGridTravel(point);
        const next = findHoveredTile(point);
        if (next === active) {
            if (active) panTile(active, point);
            return;
        }
        closeActive();
        if (next && openDesktopTile(next, point)) active = next;
    }

    function clearPointer() {
        lastPointer = null;
        updateGridTravel(null);
        closeActive();
    }

    function refreshHover(refit) {
        if (!lastPointer) return;
        updateGridTravel(lastPointer);
        if (!active) return;
        if (!isInside(stableRect(active.tile, active.grid), lastPointer)) { closeActive(); return; }
        if (refit && !refitTile(active)) { closeActive(); return; }
        panTile(active, lastPointer);
    }

    function installListeners() {
        if (listenersInstalled) return;
        listenersInstalled = true;
        document.addEventListener('pointermove', event => {
            if (event.pointerType === 'touch') return;
            syncPointer({ x: event.clientX, y: event.clientY, pointerId: event.pointerId });
        }, true);
        window.addEventListener('pointerout', event => {
            if (event.pointerType === 'touch' || event.relatedTarget !== null || event.pointerId !== lastPointer?.pointerId) return;
            clearPointer();
        });
        window.addEventListener('blur', clearPointer);
        mobileQuery.addEventListener('change', syncMode);
        reducedMotionQuery.addEventListener('change', () => {
            reducedMotion = reducedMotionQuery.matches;
            if (reducedMotion && mobile && closing) finishClose(closing);
        });
        document.addEventListener('keydown', event => {
            if (!mobile || !active) return;
            if (event.key === 'Escape') { event.preventDefault(); closeActive(true); return; }
            if (event.key !== 'Tab') return;
            /* Nonmodal sheet: native focus order remains available. */
            return;
        });
        document.addEventListener('focusin', event => {
            if (mobile && active && !active.panel.contains(event.target)) closeActive(false);
        });
        document.addEventListener('pointerdown', event => {
            if (mobile && active && event.target.closest('.topbar, .weather-panel, .huggy-widget')) closeActive(false);
        }, true);
        document.addEventListener('animationend', event => {
            if (closing && event.target === closing.panel && event.animationName === 'tile-sheet-out') finishClose(closing);
        });
        window.addEventListener('resize', () => refreshHover(true));
        window.addEventListener('scroll', () => refreshHover(false), true);
    }

    function initializeTileGrids(root = document) {
        const found = [];
        if (root.nodeType === 1 && root.matches('.tile-grid')) found.push(root);
        if (root.querySelectorAll) found.push(...root.querySelectorAll('.tile-grid'));
        for (const grid of found) {
            if (initialized.has(grid)) continue;
            const tiles = Array.from(grid.children);
            if (!tiles.length) continue;
            const gridDescriptors = tiles.map(tile => ({
                tile, grid, normal: tile.querySelector(':scope > .normal'),
                panel: tile.querySelector(':scope > .expanded')
            }));
            if (!gridDescriptors.every(({ tile, normal, panel }) =>
                tile.classList.contains('tile') && normal && panel)) {
                console.warn('Skipping malformed tile grid:', grid);
                continue;
            }
            // Reserve authored IDs in this grid before generating IDs, including detached grids.
            for (const element of grid.querySelectorAll('[id]')) reservedIds.add(element.id);
            // Prepare structure only after validation; generated IDs never replace authored IDs.
            for (const descriptor of gridDescriptors) {
                const authoredLink = descriptor.normal.querySelector(':scope > h2 > a[href]');
                descriptor.trigger = authoredLink || descriptor.normal;
                descriptor.authoredTriggerAttrs = Object.fromEntries(
                    ['tabindex', 'role', 'aria-controls', 'aria-haspopup', 'aria-expanded']
                        .map(name => [name, descriptor.trigger.getAttribute(name)])
                );
                const heading = descriptor.panel.querySelector('h2');
                if (!descriptor.panel.id) descriptor.panel.id = uniqueId('tile-panel');
                else reservedIds.add(descriptor.panel.id);
                if (heading && !heading.id) heading.id = uniqueId('tile-panel-heading');
            }
            for (const descriptor of gridDescriptors) {
                const closeButton = document.createElement('button');
                closeButton.type = 'button';
                closeButton.className = 'tile-close';
                closeButton.textContent = '×';
                closeButton.setAttribute('aria-label', 'Close details');
                closeButton.addEventListener('click', () => closeActive(true));
                descriptor.panel.prepend(closeButton);
                descriptor.closeButton = closeButton;
                updateTriggerMode(descriptor);
                descriptor.tile.addEventListener('click', event => {
                    if (
                        !mobile ||
                        descriptor.panel.contains(event.target) ||
                        event.target.closest('.tile-close')
                    ) return;
                    if (descriptor.trigger === event.target || descriptor.trigger.contains(event.target)) {
                        if (descriptor.trigger.matches('a[href]')) event.preventDefault();
                        event.stopPropagation();
                        openMobileTile(descriptor);
                        return;
                    }
                    if (event.target.closest(
                        'a[href], button, input, select, textarea, [contenteditable="true"]'
                    )) return;
                    event.stopPropagation();
                    openMobileTile(descriptor);
                });
                descriptor.trigger.addEventListener('keydown', event => {
                    if (!mobile) return;
                    if (descriptor.trigger.matches('a[href]') && event.key === ' ') {
                        event.preventDefault(); openMobileTile(descriptor); return;
                    }
                    if (descriptor.trigger === descriptor.normal && event.target === descriptor.trigger &&
                        (event.key === 'Enter' || event.key === ' ')) {
                        event.preventDefault(); openMobileTile(descriptor);
                    }
                });
                descriptor.tile.addEventListener('pointerenter', event => {
                    if (!mobile && event.pointerType !== 'touch') syncPointer({ x: event.clientX, y: event.clientY, pointerId: event.pointerId });
                });
            }
            grid.replaceChildren(buildPresetGroup(gridDescriptors));
            initialized.add(grid);
            grids.add(grid);
            gridTravel.set(grid, { tx: 0, ty: 0 });
            descriptors.push(...gridDescriptors);
            for (const descriptor of gridDescriptors) watchNormalText(descriptor);
            installListeners();
        }
    }

    window.initializeTileGrids = initializeTileGrids;
    initializeTileGrids();
})();
