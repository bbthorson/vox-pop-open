(function () {
    // Prevent double registration
    if (customElements.get('vox-pop-prompt')) return;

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
            // Try to determine domain from the script tag that loaded this.
            // This allows it to work on localhost and production automatically.
            try {
                const scripts = document.querySelectorAll('script');
                for (let script of scripts) {
                    if (script.src && script.src.includes('/widget.js')) {
                        return new URL(script.src).origin;
                    }
                }
            } catch { }
            return window.location.origin; // Fallback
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
                this._iframe.src = `${domain}/${handle}/${promptId}?mode=${mode}`;
            }
        }
    }

    customElements.define('vox-pop-prompt', VoxPopPrompt);
})();
