/**
 * Shared shell for takeover pages (PageShell): Shadow DOM, MARGIN top bar, background layer, theme switching, and common assembly for settings / favorites / Watch Later.
 * Takeover pages such as the personal space and message center start here, ensuring the top bar, colors, and day-night animations match the home page exactly.
 */
import type { Settings } from '../../shared/settings';
import { mountUpdateNotice } from './update-notice';
import { mountUpdateReminder } from './update-reminder';
import { attachNavigationGlass } from './navigation-glass';
import { loadSettings } from '../../shared/settings';
import { BackgroundLayer } from '../bg/background';
import { h, icon, ICONS, guardTyping } from '../dom';
import { COURSE_ENTRY, createHeader, type Header, SITE_LINKS } from './header';
import { createSettingsPanel, type SettingsPanel } from './settings-panel';
import { attachGlass, filtersIn } from './liquid-glass';
import { createLaterDrawer } from './drawer';
import { createHistoryDrawer } from './history-drawer';
import { createFavorites } from './favorites';
import { attachPreview } from './preview';
import type { SunMoon } from './sun-moon';
import { FilterRuntime } from '../filter-runtime';
import { uiReducedMotion as reducedMotion } from '../motion';
import { toast } from './controls';
import { ThemeWriter } from './theme-writer';
import { createCommandPalette } from './command-palette';
import { createContextMenu } from './context-menu';
import { bindCardMenu } from './card-menu';
import { mountCardPlayback } from './card-play';
import { attachTakeoverScrollBridge } from './scroll-bridge';
import css from '../styles/index';
import pagesCss from '../takeover.css?inline';

/**
 * 接管式页面（个人空间、消息中心）的公共外壳：Shadow DOM、映间顶栏、背景、主题切换、设置/收藏/稍后再看。
 * 首页 MarginApp 自成一体不动；新页面都从这里起步，保证顶栏、配色和昼夜动画完全一致。
 */
export class PageShell {
  readonly host: HTMLElement;
  readonly root: ShadowRoot;
  readonly app: HTMLElement;
  readonly main: HTMLElement;
  readonly head: Header;
  readonly filter: FilterRuntime;
  private sunMoon: SunMoon;
  private bg = new BackgroundLayer();
  private panel: SettingsPanel;
  private readonly panelMap: Record<'fav' | 'hist' | 'later', { open(): void }>;
  private fadeTimer = 0;
  private media = matchMedia('(prefers-color-scheme: dark)');
  private themeWriter = new ThemeWriter();

  readonly contextMenu = createContextMenu();

  constructor(public settings: Settings, kind: string) {
    this.host = h('div', { id: 'margin-root' });
    this.root = this.host.attachShadow({ mode: 'open' });
    guardTyping(this.host);
    this.root.append(h('style', {}, css + '\n' + pagesCss));
    this.filter = new FilterRuntime(settings);
    this.panel = createSettingsPanel(() => this.settings, () => this.bg.shader);
    const fav = createFavorites((g) => attachPreview(g, () => this.settings.hoverPreview), () => this.settings.favDirect, this.filter);
    const later = createLaterDrawer(() => this.app, this.filter);
    const hist = createHistoryDrawer();
    const cm = this.contextMenu;
    const palette = createCommandPalette([
      { id: 'wallpaper-studio', title: '打开动态壁纸库', desc: '管理本地视频与 Steam 431960 动态壁纸', cat: '操作', icon: ICONS.play, keys: ['壁纸', '动态壁纸', '背景', 'wallpaper', 'steam', '431960'], run: () => { void chrome.runtime.sendMessage({ margin: 'open-wallpaper-manager' }); } },
      { id: 'page-settings', title: '设置', cat: '操作', icon: ICONS.gear, run: () => this.panel.sheet.open() },
      { id: 'page-favorites', title: '收藏夹', cat: '跳转', icon: ICONS.fav, run: () => fav.open() },
      { id: 'page-later', title: '稍后再看', cat: '跳转', icon: ICONS.later, run: () => later.open() },
    ]);
    panels.fav = fav;
    panels.later = later;
    panels.hist = hist;
    this.panelMap = { fav, later, hist };
    this.head = createHeader({
      onTheme: () => this.toggleTheme(),
      onSettings: () => this.panel.sheet.open(),
      onSearch: (q, origin) => palette.open(q, origin),
      msgRemind: () => this.settings.msgRemind,
      filter: this.filter,
      tabs: [
        ...SITE_LINKS,
        'separator',
        { title: '收藏', icon: ICONS.fav, run: () => fav.open() },
        { title: '稍后', icon: ICONS.later, run: () => later.open() },
        COURSE_ENTRY,
      ],
    });
    this.sunMoon = this.head.sunMoon;
    this.main = h('main', { class: `main tk tk-${kind}` });
    const exit = h('button', { class: 'ghost small', type: 'button', onclick: () => { sessionStorage.setItem('margin:off', '1'); location.reload(); } }, '本次回到 B 站原版');
    this.app = h('div', { class: 'app', 'data-glass': settings.glass, 'data-glass-preset': settings.glassPreset },
      this.bg.el, this.head.el, this.main,
      h('button', { type: 'button', class: 'page-back-top', 'aria-label': '返回顶部', onclick: () => this.app.scrollTo({ top: 0, behavior: this.settings.reduceMotion ? 'instant' : 'smooth' }) }, icon(ICONS.arrowUp)),
      h('footer', { class: 'foot tk-foot' }, exit, h('span', {}, '映间 MARGIN · 非 B 站官方')),
      this.panel.sheet.el, fav.el, later.el, hist.el, palette.el, cm.el,
    );
    // 标记抽屉状态；大面板使用实底，可见背景保持动态。
    mountCardPlayback(this.root, this.app, this.bg);
    bindCardMenu(this.app, cm, () => this.app, { onLater: () => later.open() });
    this.root.append(this.app);
    attachTakeoverScrollBridge(this.app);
    mountUpdateNotice(this.app);
    mountUpdateReminder(this.app);
    const lg = filtersIn(this.root);
    attachNavigationGlass(this.head, lg);
    this.applyTheme();
    this.media.addEventListener('change', () => this.applyTheme());
  }

  /** 空间页内部复用同一个外壳实例持有的抽屉，避免重复挂载隐藏 DOM。 */
  openPanel(kind: 'fav' | 'hist' | 'later'): void {
    this.panelMap[kind].open();
  }

  /** 页面里的胶囊控件也做成液态玻璃 */
  glass(el: HTMLElement): void { attachGlass(el, filtersIn(this.root)); }

  update(s: Settings): void {
    s = this.themeWriter.sync(s);
    this.app.dataset.glass = s.glass;
    this.app.dataset.glassPreset = s.glassPreset;
    this.app.classList.toggle('margin-ui-still', !s.uiEffects);
    const prev = this.settings;
    this.settings = s;
    this.app.classList.toggle('header-static', this.settings.headerStatic);
    this.filter.update(s);
    if (prev.reduceMotion !== s.reduceMotion || prev.theme !== s.theme || JSON.stringify(prev.bg) !== JSON.stringify(s.bg)) this.applyTheme();
    this.head.setMsgRemind(s.msgRemind);
    this.panel.sync(s);
  }

  resolved(): 'light' | 'dark' {
    const t = this.settings.theme;
    return t === 'auto' ? (this.media.matches ? 'dark' : 'light') : t;
  }

  private applyTheme(): void {
    const t = this.resolved();
    this.app.dataset.theme = t;
    this.app.dataset.bg = this.settings.bg.mode;
    this.app.classList.toggle('margin-reduce', this.settings.reduceMotion);
    this.app.classList.toggle('margin-ui-still', !this.settings.uiEffects);
    this.app.classList.toggle('header-static', this.settings.headerStatic);
    document.documentElement.style.background = t === 'dark' ? '#111' : '#f5f4f1';
    this.sunMoon.set(t, !reducedMotion());
    this.bg.apply(this.settings.bg, t)
      .catch(() => console.warn('[MARGIN] 背景暂时不可用'))
      .then(() => this.panel.sync(this.settings));
  }

  private async toggleTheme(): Promise<void> {
    const next = this.resolved() === 'dark' ? 'light' : 'dark';
    if (!reducedMotion()) {
      this.app.classList.add('theme-fading');
      this.app.style.setProperty('--fade', `${this.sunMoon.duration}ms`);
      clearTimeout(this.fadeTimer);
      this.fadeTimer = window.setTimeout(() => this.app.classList.remove('theme-fading'), this.sunMoon.duration + 100);
    }
    this.settings = { ...this.settings, theme: next };
    this.applyTheme();
    try { await this.themeWriter.save(next); }
    catch {
      this.update(await loadSettings().catch(() => this.settings));
      toast(this.app, '主题设置保存失败，请重试');
    }
  }
}


/** 空间页等外部页面复用顶栏已有的抽屉（收藏夹 / 稍后再看） */
export const panels: { fav?: { open(): void }; later?: { open(): void }; hist?: { open(): void } } = {};
