declare function acquireVsCodeApi(): { postMessage(data: unknown): void }
export const vscode = acquireVsCodeApi()
export const app = document.querySelector('main')!
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}
export function button(label: string, action: (ev: MouseEvent) => void, cls = '', title = label) {
  const node = el('button', cls, label)
  node.title = title
  node.onclick = action
  return node
}
export function svg(tag: string, values: Record<string, string | number>) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [k, v] of Object.entries(values)) node.setAttribute(k, String(v))
  return node
}
