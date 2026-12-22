(() => {
    const minTimePerLetterMs = 75;
    const maxTimePerLetterMs = 100;
    const mistypeChance = 0.5;
    const consecutiveMistypeChance = 0.05;
    const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce), (max-width: 768px)");
    const typeOnLoads = Array.from(document.querySelectorAll(".type-on-load"));
    const states = typeOnLoads.map(el => ({ el, text: el.textContent }));
    let generation = 0;
    let observer = null;
    let observedAnchors = new Set();

    function RandomInt(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
    function Sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
    function RandomSegments(text) {
        const segments = [];
        let segmentCount = Math.min(2, text.length);
        while (segmentCount < text.length && Math.random() < 0.5) segmentCount++;
        let remaining = text;
        for (let i = 0; i < segmentCount; i++) {
            const segmentsLeft = segmentCount - i;
            const length = segmentsLeft === 1 ? remaining.length : RandomInt(1, remaining.length - segmentsLeft + 1);
            segments.push(remaining.slice(0, length));
            remaining = remaining.slice(length);
        }
        return segments;
    }
    async function MistypeAnimation(el, text, nextSegment, current) {
        const alphabet = "abcdefghijklmnopqrstuvwxyz";
        const chance = Math.random();
        const letterCount = chance < 0.7 ? 1 : chance < 0.9 ? 2 : 3;
        const delay = RandomInt(minTimePerLetterMs, maxTimePerLetterMs);
        const continuationLength = RandomInt(1, Math.min(3, nextSegment.length));
        let mistyped = "";
        el.textContent = text + "|";
        for (let i = 0; i < letterCount; i++) {
            await Sleep(delay);
            if (current !== generation) return false;
            mistyped += alphabet[RandomInt(0, alphabet.length - 1)];
            el.textContent = text + mistyped + "|";
        }
        for (const letter of nextSegment.slice(letterCount, continuationLength)) {
            await Sleep(delay);
            if (current !== generation) return false;
            mistyped += letter;
            el.textContent = text + mistyped + "|";
        }
        while (mistyped.length > 0) {
            await Sleep(minTimePerLetterMs);
            if (current !== generation) return false;
            mistyped = mistyped.slice(0, -1);
            el.textContent = text + mistyped + "|";
        }
        el.textContent = text;
        return true;
    }
    async function TypeAnimation(el, text, segment, current) {
        const delay = RandomInt(minTimePerLetterMs, maxTimePerLetterMs);
        el.textContent = text + "|";
        for (const letter of segment) {
            await Sleep(delay);
            if (current !== generation) return text;
            text += letter;
            el.textContent = text + "|";
        }
        el.textContent = text;
        return text;
    }
    async function animateState(state, current) {
        let textNew = "";
        let hasMistyped = false;
        const segments = RandomSegments(state.text);
        for (let i = 0; i < segments.length; i++) {
            if (current !== generation) return;
            if (i > 0 && (!hasMistyped || Math.random() < mistypeChance)) {
                do {
                    if (!await MistypeAnimation(state.el, textNew, segments[i], current)) return;
                    if (current !== generation) return;
                    hasMistyped = true;
                } while (current === generation && Math.random() < consecutiveMistypeChance);
            }
            textNew = await TypeAnimation(state.el, textNew, segments[i], current);
            if (current !== generation) return;
        }
    }
    function startNormalTyping() {
        const current = ++generation;
        observer = new IntersectionObserver(
            entries => {
                for (const entry of entries) {
                    if (!entry.isIntersecting || current !== generation) continue;
                    observer.unobserve(entry.target);
                    states.filter(state => state.anchor === entry.target).forEach(state => {
                        state.el.classList.add("type-on-load-active");
                        if (state.el.textContent !== state.text) {
                            void animateState(state, current);
                        }
                    });
                }
            },
            { threshold: 0 }
        );
        observedAnchors = new Set();
        states.forEach(state => {
            if (state.el.childElementCount !== 0 || state.text.trim() === "") return;
            const anchor =
                state.el.closest(".section-header") ||
                state.el.closest(".writing-projects") ||
                state.el.closest(".site-footer") ||
                state.el.closest(".hero") ||
                state.el.closest("p") ||
                document.body;
            state.anchor = anchor;
            if (!anchor.getBoundingClientRect().width || !anchor.getBoundingClientRect().height) return;
            state.el.textContent = "";
            if (!observedAnchors.has(anchor)) {
                observedAnchors.add(anchor);
                observer.observe(anchor);
            }
        });
    }
    function showStatic() {
        generation++;
        if (observer) observer.disconnect();
        observer = null;
        states.forEach(({ el, text }) => {
            el.textContent = text;
            el.classList.add("type-on-load-active");
        });
    }
    if (reducedMotionQuery.matches) showStatic();
    else startNormalTyping();
    reducedMotionQuery.addEventListener?.("change", () => {
        if (reducedMotionQuery.matches) showStatic();
    });
})();
