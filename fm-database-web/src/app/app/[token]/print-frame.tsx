/**
 * Every page under /app/<token> renders inside `.ochre-stage` (app/layout.tsx):
 * a `position: fixed; inset: 0; overflow: hidden` frame that holds the phone
 * app. A paper page inside it is cut to ONE screenful, on screen and on paper:
 * Chrome printed a whole week as a single page, and iPhone Safari gave a client
 * "2 pages, one blank" (8 Dec 2026). So each paper surface (/print,
 * /kitchen-sheet, /keepsake) renders this to turn the frame back into normal
 * document flow. It renders only on those routes, which are reached by full
 * page loads, so the app itself keeps its fixed frame.
 *
 * print-frame.test.ts pins that every paper page renders it.
 */
export const PRINT_FRAME_CSS = `
  html, body { height: auto !important; overflow: visible !important; background: #fff !important; }
  .ochre-stage {
    position: static !important;
    inset: auto !important;
    z-index: auto !important;
    display: block !important;
    overflow: visible !important;
    background: #fff !important;
  }
  @media print {
    body > div, body > div > main {
      display: block !important;
      min-height: 0 !important;
      height: auto !important;
      padding: 0 !important;
      overflow: visible !important;
    }
    /* The sheet's bottom padding spilled onto a page of its own whenever the
       last recipe ended at the foot of a page: a trailing blank page. */
    .ochre-stage > main { padding-bottom: 0 !important; }
    .ochre-stage > main > :last-child { margin-bottom: 0 !important; padding-bottom: 0 !important; }
  }
`;

export function PrintFrameRelease() {
  return <style>{PRINT_FRAME_CSS}</style>;
}
