import type { DevdeckApi } from '../shared/types';

declare global {
  interface Window {
    devdeck: DevdeckApi;
  }
}

/** preload 注入的唯一入口；开发期 vite 直接跑在 electron 里也有。 */
export const api: DevdeckApi = window.devdeck;
