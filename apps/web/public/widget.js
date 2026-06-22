(function () {
    // Prevent double registration
    if (customElements.get('vox-pop-prompt')) return;

    // Capture the loading script's origin synchronously. `document.currentScript`
    // is only valid during this initial execution, not inside the later element
    // callbacks — so resolve it once here and reuse it in getDomain().
    const SCRIPT_ORIGIN = (() => {
        try {
            if (document.currentScript && document.currentScript.src) {
                return new URL(document.currentScript.src).origin;
            }
        } catch { }
        return null;
    })();

    const TEMPLATE = document.createElement('template');
    TEMPLATE.innerHTML = `
    <style>
      :host {
        display: block;
        width: 100%;
        min-height: 600px;
        overflow: hidden;
        border-radius: 8px;
        background: transparent;
      }
      iframe {
        width: 100%;
        height: 100%;
        border: none;
        display: block;
      }
    </style>
    <iframe allow="microphone" scrolling="no" style="overflow:hidden"></iframe>
  `;

    class VoxPopPrompt extends HTMLElement {
        constructor() {
            super();
            this.attachShadow({ mode: 'open' });
            this.shadowRoot.appendChild(TEMPLATE.content.cloneNode(true));
            this._iframe = this.shadowRoot.querySelector('iframe');
        }

        static get observedAttributes() {
            return ['handle', 'prompt-id', 'height', 'mode'];
        }

        attributeChangedCallback(name, oldValue, newValue) {
            if (oldValue !== newValue) {
                this.render();
            }
        }

        connectedCallback() {
            this.render();
        }

        getDomain() {
            // Prefer the origin captured at load time (above).
            if (SCRIPT_ORIGIN) return SCRIPT_ORIGIN;
            // Fallback (e.g. ES-module load where currentScript was null): find
            // the widget.js script tag. Works on localhost + production.
            try {
                const scripts = document.querySelectorAll('script');
                for (let script of scripts) {
                    if (script.src && script.src.includes('/widget.js')) {
                        return new URL(script.src).origin;
                    }
                }
            } catch { }
            return window.location.origin; // Last-resort fallback
        }

        render() {
            const handle = this.getAttribute('handle');
            const promptId = this.getAttribute('prompt-id');
            const height = this.getAttribute('height');
            const mode = this.getAttribute('mode') || 'embed';

            if (height) {
                this.style.height = height;
            } else if (mode === 'card') {
                // Card mode is compact — auto-size instead of 600px min
                this.style.minHeight = '160px';
                this.style.height = 'auto';
            }

            if (handle && promptId) {
                const domain = this.getDomain();
                const newSrc = `${domain}/${handle}/${promptId}?mode=${mode}`;
                // Both connectedCallback and attributeChangedCallback call
                // render() during init; only touch src when it actually changes
                // so we don't trigger a redundant iframe reload.
                if (this._iframe.getAttribute('src') !== newSrc) {
                    this._iframe.src = newSrc;
                }
            }
        }
    }

    customElements.define('vox-pop-prompt', VoxPopPrompt);
})();
