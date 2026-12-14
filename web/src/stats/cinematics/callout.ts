// The mistake-callout textbox + SVG leader line, plus the rewind wash — 2D
// DOM overlays positioned over the clip canvas (port of viewer.js's
// `_mistakeCalloutBox` / `_mistakeCalloutSvg` / `_rewindOverlay` and the
// layout half of `_updateMistakeCallout`). Styling lives in styles.css under
// `.aw-callout-*` / `.aw-rewind-overlay` so type tokens and theming stay
// centralized; the box offsets below are scaled down from RLVision's
// full-screen viewer to this compact clip canvas.

const SVG_NS = "http://www.w3.org/2000/svg";

// RLVision used 240/100 with ±130/−110 offsets on a full-screen canvas; the
// event clip canvas is ~360×208, so everything is roughly halved.
const BOX_MAX_W = 200;
const BOX_EST_H = 72;
const OFFSET_X = 56;
const OFFSET_Y = -52;

export interface CalloutUpdate {
  text: string;
  /** Border/leader-line color (per-kind mistake color or team color). */
  color: string;
  /** Anchor in canvas CSS pixels, or null for the fixed corner fallback. */
  anchor: { x: number; y: number } | null;
  /** Hide the leader-line tip dot (bird's-eye: the ring is the anchor). */
  dotHidden: boolean;
  width: number;
  height: number;
}

export class CalloutOverlay {
  private readonly box: HTMLDivElement;
  private readonly message: HTMLDivElement;
  private readonly svg: SVGSVGElement;
  private readonly line: SVGLineElement;
  private readonly dot: SVGCircleElement;
  private readonly rewind: HTMLDivElement;
  private readonly resizeObserver: ResizeObserver | null;

  private boxWidth = BOX_MAX_W;
  private boxHeight = BOX_EST_H;
  private lastText = "";
  private lastColor = "";
  private lastBoxX = Number.NaN;
  private lastBoxY = Number.NaN;
  private lastVisible = false;
  private lastSvgVisible = false;
  private lastViewBox = "";
  private lastDotHidden: boolean | null = null;
  private lastRewindVisible = false;

  constructor(container: HTMLElement) {
    this.box = document.createElement("div");
    this.box.className = "aw-callout-box";
    this.box.style.left = "0";
    this.box.style.top = "0";
    this.box.style.willChange = "transform";
    this.box.style.display = "none";
    this.message = document.createElement("div");
    this.box.appendChild(this.message);

    this.svg = document.createElementNS(SVG_NS, "svg");
    this.svg.setAttribute("class", "aw-callout-svg");
    this.svg.style.display = "none";
    this.line = document.createElementNS(SVG_NS, "line");
    this.line.setAttribute("stroke-width", "2");
    this.line.setAttribute("stroke-dasharray", "5,4");
    this.svg.appendChild(this.line);
    this.dot = document.createElementNS(SVG_NS, "circle");
    this.dot.setAttribute("r", "4");
    this.svg.appendChild(this.dot);

    this.rewind = document.createElement("div");
    this.rewind.className = "aw-rewind-overlay";
    this.rewind.style.display = "none";
    this.rewind.innerHTML =
      `<svg viewBox="0 0 64 48" width="52" height="39">` +
      `<polygon points="30,4 30,44 4,24" fill="#ffffff"></polygon>` +
      `<polygon points="60,4 60,44 34,24" fill="#ffffff"></polygon>` +
      `</svg>`;

    container.appendChild(this.svg);
    container.appendChild(this.box);
    container.appendChild(this.rewind);

    // Track callout box dimensions asynchronously instead of calling
    // getBoundingClientRect() after style writes every frame (which forces a
    // synchronous document reflow at 60fps).
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver((entries) => {
        const rect = entries[0]?.contentRect;
        if (rect && rect.width > 0 && rect.height > 0) {
          this.boxWidth = this.box.offsetWidth || rect.width;
          this.boxHeight = this.box.offsetHeight || rect.height;
        }
      });
      this.resizeObserver.observe(this.box);
    } else {
      this.resizeObserver = null;
    }
  }

  update(input: CalloutUpdate): void {
    const { width: w, height: h } = input;
    const textChanged = input.text !== this.lastText;
    if (textChanged) {
      this.lastText = input.text;
      this.message.textContent = input.text;
    }
    if (input.color !== this.lastColor) {
      this.lastColor = input.color;
      this.box.style.borderColor = input.color;
      this.box.style.boxShadow = `0 0 12px ${input.color}73`;
      this.line.setAttribute("stroke", input.color);
      this.dot.setAttribute("fill", input.color);
    }

    let boxX: number;
    let boxY: number;
    if (input.anchor) {
      const { x: sx, y: sy } = input.anchor;
      boxX = sx + OFFSET_X;
      if (boxX + BOX_MAX_W + 8 > w) boxX = sx - OFFSET_X - BOX_MAX_W;
      if (boxX < 6) boxX = 6;
      boxY = sy + OFFSET_Y;
      if (boxY < 6) boxY = sy + Math.abs(OFFSET_Y);
      if (boxY + BOX_EST_H > h) boxY = h - BOX_EST_H;
    } else {
      boxX = Math.max(6, w - BOX_MAX_W - 12);
      boxY = 10;
    }
    if (boxX !== this.lastBoxX || boxY !== this.lastBoxY) {
      this.lastBoxX = boxX;
      this.lastBoxY = boxY;
      this.box.style.transform = `translate3d(${boxX}px, ${boxY}px, 0)`;
    }
    if (!this.lastVisible) {
      this.lastVisible = true;
      this.box.style.display = "block";
    }

    if (!input.anchor) {
      if (this.lastSvgVisible) {
        this.lastSvgVisible = false;
        this.svg.style.display = "none";
      }
      return;
    }

    // Measure once when ResizeObserver is unavailable and text just changed.
    if (!this.resizeObserver && textChanged) {
      this.boxWidth = this.box.offsetWidth || BOX_MAX_W;
      this.boxHeight = this.box.offsetHeight || BOX_EST_H;
    }

    const cx = boxX + this.boxWidth / 2;
    const lineEndX = input.anchor.x < cx ? boxX : boxX + this.boxWidth;
    const lineEndY = boxY + this.boxHeight / 2;
    this.line.setAttribute("x1", String(input.anchor.x));
    this.line.setAttribute("y1", String(input.anchor.y));
    this.line.setAttribute("x2", String(lineEndX));
    this.line.setAttribute("y2", String(lineEndY));
    this.dot.setAttribute("cx", String(input.anchor.x));
    this.dot.setAttribute("cy", String(input.anchor.y));
    if (this.lastDotHidden !== input.dotHidden) {
      this.lastDotHidden = input.dotHidden;
      this.dot.style.display = input.dotHidden ? "none" : "";
    }
    const viewBox = `0 0 ${w} ${h}`;
    if (viewBox !== this.lastViewBox) {
      this.lastViewBox = viewBox;
      this.svg.setAttribute("viewBox", viewBox);
    }
    if (!this.lastSvgVisible) {
      this.lastSvgVisible = true;
      this.svg.style.display = "block";
    }
  }

  hide(): void {
    if (this.lastVisible) {
      this.lastVisible = false;
      this.box.style.display = "none";
    }
    if (this.lastSvgVisible) {
      this.lastSvgVisible = false;
      this.svg.style.display = "none";
    }
  }

  setRewindVisible(visible: boolean): void {
    if (this.lastRewindVisible === visible) return;
    this.lastRewindVisible = visible;
    this.rewind.style.display = visible ? "flex" : "none";
  }

  dispose(): void {
    this.resizeObserver?.disconnect();
    this.box.remove();
    this.svg.remove();
    this.rewind.remove();
  }
}
