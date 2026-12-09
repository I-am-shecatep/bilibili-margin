/**
 * Search keyword highlighting: writes the suggest_high_light fragments returned by Bilibili's API into an element after DOMPurify filtering,
 * allowing only em / mark, no attributes; used by the suggestion / trending panels of command-palette and hero-search.
 */
import DOMPurify from 'dompurify';

/**
 * 网络搜索高亮（B 站接口返回的 <em class="suggest_high_light"> 片段）经 DOMPurify 过滤：
 * 只允许 em / mark 和文字，不接受属性或其他元素。只有搜索相关 UI 用得到，所以和 dom.ts 分开。
 */
export function highlight(el: Element, html: string): void {
  const fragment = DOMPurify.sanitize(html, { ALLOWED_TAGS: ['em', 'mark'], ALLOWED_ATTR: [], RETURN_DOM_FRAGMENT: true }) ?? document.createDocumentFragment();
  fragment.querySelectorAll('em').forEach(em => { const mark = document.createElement('mark'); mark.replaceChildren(...em.childNodes); em.replaceWith(mark); });
  el.replaceChildren(fragment);
}
