import { isLive } from './routes';
import { SC_CHAT_CONTROL, SC_START, SC_UPDATE, scId, scMessage, type LiveSc, type ScUpdate } from './live-sc-protocol';

type Room = { roomID?: number; shortRoomID?: number; liveTime?: number; liveStatus?: string };
type NativeSc = {
  id?: unknown;
  startTime?: number;
  startCountingTime?: number;
  price?: number;
  message?: string;
  time?: number;
  show?: boolean;
  userInfo?: { uname?: string; isMystery?: boolean };
};
type State = {
  baseInfoRoom?: Room;
  superChat?: { superChatBlock?: boolean; superChatList?: NativeSc[]; currentSuperChat?: NativeSc };
};
type Store = {
  state: State;
  watch: (read: (state: State) => string, change: () => void) => () => void;
  subscribe: (callback: (mutation: { type: string; payload?: { items?: NativeSc[] } }, state: State) => void) => () => void;
};
type DeleteHandler = (message: { roomid?: unknown; data?: { ids?: unknown[] } }) => void;
type DeleteBus = {
  A?: { superChatMessageDelete?: string };
  x?: { on?: (event: string, handler: DeleteHandler) => void };
};
type Runtime = ((id: string) => DeleteBus) & { m?: Record<string, Function> };

function nativeStore(): Store | undefined {
  // These native Vue roots share the live-room store, including when the player changes layouts.
  for (const selector of [SC_CHAT_CONTROL, '#chat-msg-bubble-vm']) {
    const root = document.querySelector(selector);
    for (const node of [root, root?.firstElementChild]) {
      const store = (node as (Element & { __vue__?: { $store?: Store } }) | null)?.__vue__?.$store;
      if (store?.state.superChat && typeof store.watch === 'function' && typeof store.subscribe === 'function') return store;
    }
  }
}

function watchDeletes(handler: DeleteHandler): void {
  // Only the site's SC bus can distinguish DELETE from the countdown and queue eviction.
  // Ask the initialized runtime for the existing module. Do not hook WebSocket or native handlers.
  const chunks = (window as unknown as {
    webpackChunklive_room?: Array<[unknown[], Record<string, never>, (runtime: Runtime) => void]>;
  }).webpackChunklive_room;
  if (!chunks || chunks.push === Array.prototype.push) return;
  chunks.push([['margin-live-sc-observer'], {}, runtime => {
    const matches = (factory: Function | undefined) => {
      const source = factory?.toString();
      return source && /["']superChatMessageDelete["']/.test(source) && /["']superChatEntrance["']/.test(source)
        && /["']SuperChat["']/.test(source);
    };
    const factories = runtime.m;
    if (!factories) return;
    const id = matches(factories['55945']) ? '55945'
      : Object.keys(factories).find(key => matches(factories[key]));
    if (!id) return;
    const bus = runtime(id);
    const event = bus.A?.superChatMessageDelete;
    if (event) bus.x?.on?.(event, handler);
  }]);
}

function connect(store: Store): void {
  let room = '';
  let start = 0;
  let live = false;
  let minimumStart = 0;
  let pending: LiveSc[] = [];
  let pendingDeletes: string[] = [];
  let lookup: AbortController | undefined;
  const matchesAddress = () => {
    const path = location.pathname.split('/')[1];
    return isLive() && (path === room || path === scId(store.state.baseInfoRoom?.shortRoomID));
  };
  const emit = (update: ScUpdate) => {
    if (matchesAddress()) window.dispatchEvent(new CustomEvent(SC_UPDATE, { detail: JSON.stringify(update) }));
  };
  const announce = () => emit({ type: 'room', room, start });
  const acceptStart = (confirmedStart: number) => {
    start = confirmedStart;
    announce();
    if (pending.length) emit({ type: 'messages', room, start, items: pending });
    if (pendingDeletes.length) emit({ type: 'delete', room, start, ids: pendingDeletes });
    pending = [];
    pendingDeletes = [];
  };
  const confirmRestart = async (expectedRoom: string, after: number, signal: AbortSignal) => {
    // Native LIVE can update liveStatus without updating liveTime. Reuse the public room-init
    // source only on an observed restart, then let refreshes use the same canonical start time.
    for (const delay of [0, 1200, 4000]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (signal.aborted) return;
      try {
        const response = await fetch(`https://api.live.bilibili.com/room/v1/Room/room_init?id=${expectedRoom}`, {
          credentials: 'omit', cache: 'no-store', signal,
        });
        const result = await response.json();
        const data = result.data;
        if (!signal.aborted && live && result.code === 0 && scId(data?.room_id) === expectedRoom
          && data.live_status === 1 && Number.isSafeInteger(data.live_time) && data.live_time >= after) {
          acceptStart(data.live_time);
          return;
        }
      } catch { /* Retry only during this transition. */ }
    }
    if (!signal.aborted) {
      pending = [];
      pendingDeletes = [];
      lookup = undefined;
    }
  };
  const syncRoom = () => {
    const info = store.state.baseInfoRoom;
    const nativeRoom = scId(info?.roomID);
    if (!nativeRoom) return;
    const nativeStart = Number(scId(info?.liveTime));
    const nativeLive = info?.liveStatus === 'LIVE';
    if (room !== nativeRoom) {
      lookup?.abort();
      room = nativeRoom;
      live = nativeLive;
      minimumStart = !nativeLive && nativeStart ? nativeStart + 1 : nativeStart;
      pending = [];
      pendingDeletes = [];
      start = nativeLive ? nativeStart : 0;
      announce();
    } else if (!nativeLive && live) {
      lookup?.abort();
      live = false;
      minimumStart = Math.max(start, nativeStart) + 1;
      pending = [];
      pendingDeletes = [];
    } else if (nativeLive && !live) {
      live = true;
      if (nativeStart > start && nativeStart >= minimumStart) {
        acceptStart(nativeStart);
      } else {
        minimumStart = Math.max(minimumStart, start + 1, nativeStart + 1,
          nativeStart ? 0 : Math.floor(Date.now() / 1000) - 30);
        start = 0;
        announce();
        lookup = new AbortController();
        void confirmRestart(room, minimumStart, lookup.signal);
      }
    } else if (nativeLive && nativeStart > start && nativeStart >= minimumStart) {
      lookup?.abort();
      acceptStart(nativeStart);
    }
  };
  store.watch(
    state => {
      const info = state.baseInfoRoom;
      return `${info?.roomID}/${info?.shortRoomID}/${info?.liveStatus}/${info?.liveTime}`;
    },
    syncRoom,
  );
  const accept = (incoming: NativeSc[]) => {
    if (store.state.superChat?.superChatBlock) return;
    syncRoom();
    if (!live || !matchesAddress()) return;
    const items = incoming.flatMap(item => {
      if (item?.show !== true) return [];
      const message = scMessage({
        id: scId(item.id),
        sentAt: item.startTime,
        nickname: item.userInfo?.uname || (item.userInfo?.isMystery ? '神秘人' : '未显示昵称'),
        amount: item.price,
        duration: item.time,
        message: item.message,
      });
      return message ? [message] : [];
    });
    if (!items.length) return;
    if (start) emit({ type: 'messages', room, start, items });
    else if (lookup && !lookup.signal.aborted) pending = [...pending, ...items].slice(-500);
  };
  store.subscribe(({ type, payload }) => {
    // This batch contains accepted socket messages. The initial room snapshot and private
    // pending-review state use different mutations.
    if (type === 'superChat/SET_SUPER_CHAT_LIST_BATCH' && Array.isArray(payload?.items)) accept(payload.items);
  });
  try {
    watchDeletes(event => {
      const eventRoom = scId(event?.roomid);
      if (!matchesAddress() || (eventRoom && eventRoom !== room
        && eventRoom !== scId(store.state.baseInfoRoom?.shortRoomID))) return;
      const ids = Array.isArray(event?.data?.ids) ? event.data.ids.map(scId).filter(Boolean) : [];
      if (!ids.length) return;
      if (start) emit({ type: 'delete', room, start, ids });
      else if (lookup && !lookup.signal.aborted) pendingDeletes = [...pendingDeletes, ...ids].slice(-500);
    });
  } catch { /* The SC bus is private to the site; the Vue feed can still be read. */ }
  const navigation = (window as unknown as { navigation?: EventTarget }).navigation;
  navigation?.addEventListener('navigatesuccess', announce);
  window.addEventListener('popstate', announce);
  window.addEventListener('pageshow', announce);
  syncRoom();
  // Recover live arrivals during the short interval before the native Vue roots expose the store.
  // Both clocks must be from this document's visit, so the room's preloaded list is excluded.
  const enteredAt = Math.floor(performance.timeOrigin / 1000);
  const chat = store.state.superChat;
  const early = [...(chat?.superChatList ?? []), chat?.currentSuperChat].filter((item): item is NativeSc =>
    !!item && (item.startTime ?? 0) >= enteredAt && (item.startCountingTime ?? 0) >= enteredAt);
  // The native countdown can already have decremented these rows' remaining time.
  accept(early.map(item => ({ ...item, time: undefined })));
}

if (isLive()) {
  window.addEventListener(SC_START, () => {
    const deadline = Date.now() + 45000;
    const ready = () => {
      const store = nativeStore();
      if (store) connect(store);
      else if (isLive() && Date.now() < deadline) setTimeout(ready, 150);
    };
    ready();
  }, { once: true });
}
