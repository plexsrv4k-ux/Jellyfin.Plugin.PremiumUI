/**
 * Jellyfin pide a `/Items/Latest` un límite fijo de 16 tarjetas. Para poder
 * mostrar hasta 30, se reescribe el parámetro `limit` de
 * esas peticiones y el excedente se oculta en el DOM (`applyRecentLimit`).
 *
 * El parche se instala al cargar el script, antes de que Jellyfin monte Inicio.
 * Se apoya en `XMLHttpRequest` porque es el transporte que usa el SDK de
 * Jellyfin Web 12.4 para esta llamada; `fetch` no interviene.
 */

const NATIVE_LIMIT = 16;
const MAX_LIMIT = 30;
const STORAGE_KEY = 'premiumui-latest-limit';
const PATCH_FLAG = '__premiumUiLatestLimit__';

type PatchedWindow = Window & { [PATCH_FLAG]?: boolean };

/**
 * El parche se instala antes de conocer la configuración, así que usa el último
 * valor visto en este navegador; la primera vez pide el máximo.
 */
let requested = clampLimit(readStored());

function readStored(): number {
    try {
        return Number(window.localStorage.getItem(STORAGE_KEY)) || MAX_LIMIT;
    } catch {
        return MAX_LIMIT;
    }
}

function clampLimit(value: number): number {
    return Math.min(MAX_LIMIT, Math.max(NATIVE_LIMIT, Math.round(value)));
}

/** Guarda el número de tarjetas configurado para no pedir más de lo necesario. */
export function setLatestLimit(value: number | undefined): void {
    requested = clampLimit(value ?? NATIVE_LIMIT);

    try {
        window.localStorage.setItem(STORAGE_KEY, String(requested));
    } catch {
        // Sin almacenamiento, el valor solo dura esta sesión.
    }
}

function rewrite(url: string): string {
    if (!/\/Items\/Latest(?:[/?]|$)/.test(url)) {
        return url;
    }

    if (/([?&]limit=)\d+/i.test(url)) {
        return url.replace(/([?&]limit=)\d+/i, `$1${requested}`);
    }

    return `${url}${url.includes('?') ? '&' : '?'}limit=${requested}`;
}

/**
 * Instala el parche una sola vez. Es idempotente para que los refrescos de
 * configuración no acumulen capas de `open`.
 */
export function installLatestLimitHook(): void {
    if (typeof window === 'undefined' || typeof XMLHttpRequest === 'undefined') {
        return;
    }

    const target = window as PatchedWindow;

    if (target[PATCH_FLAG]) {
        return;
    }

    const prototype = XMLHttpRequest.prototype;
    const original = prototype.open;

    prototype.open = function open(
        this: XMLHttpRequest,
        method: string,
        url: string | URL,
        ...rest: unknown[]
    ): void {
        const next = typeof url === 'string' ? rewrite(url) : url;
        return (original as (...args: unknown[]) => void).call(this, method, next, ...rest);
    } as typeof prototype.open;

    target[PATCH_FLAG] = true;
}
