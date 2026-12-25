// pdf.js' worker half, handed to pdf.js as a module in a tab (pdf-draw.ts). The
// package types its main module only.
declare module 'pdfjs-dist/build/pdf.worker.mjs' {
	export const WorkerMessageHandler: unknown;
}
