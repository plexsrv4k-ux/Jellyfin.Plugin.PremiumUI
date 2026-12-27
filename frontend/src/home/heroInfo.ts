/** Datos ampliados de los títulos del hero, en una sola petición por lista. */
export interface HeroInfo {
    Id: string;
    Type?: string;
    Overview?: string;
    Genres?: string[];
    CommunityRating?: number;
    OfficialRating?: string;
    ImageTags?: Record<string, string>;
    ParentLogoItemId?: string;
    RemoteTrailers?: { Url?: string }[];
    UserData?: { IsFavorite?: boolean; PlaybackPositionTicks?: number };
}

const RETRY_MS = 30_000;

let owner = '';
const known = new Map<string, HeroInfo>();
let pendingKey = '';
let failedAt = 0;

export function currentUserId(): string {
    try {
        return window.ApiClient?.getCurrentUserId?.() ?? '';
    } catch {
        return '';
    }
}

/** Vacía los datos si cambia la sesión: los favoritos son de cada usuario. */
function checkOwner(): string {
    const user = currentUserId();

    if (user !== owner) {
        owner = user;
        known.clear();
        pendingKey = '';
        failedAt = 0;
    }

    return user;
}

export function heroInfo(id: string | undefined): HeroInfo | null {
    checkOwner();
    return id ? known.get(id) ?? null : null;
}

/** Pide los datos que falten y avisa con `done` cuando estén disponibles. */
export function loadHeroInfo(ids: string[], done: () => void): void {
    const user = checkOwner();
    const missing = ids.filter((id) => !known.has(id));
    const key = missing.join(',');

    if (!window.ApiClient || missing.length === 0 || key === pendingKey || Date.now() - failedAt < RETRY_MS) {
        return;
    }

    pendingKey = key;

    const url = `${window.ApiClient.getUrl('Items')}?Ids=${key}`
        + (user ? `&userId=${encodeURIComponent(user)}` : '')
        + '&Fields=Overview,Genres,RemoteTrailers'
        + '&EnableUserData=true&EnableImages=true&EnableTotalRecordCount=false';

    window.ApiClient.getJSON<{ Items?: HeroInfo[] }>(url).then((response) => {
        if (user !== owner) {
            return;
        }

        // Los que el servidor no devuelve se anotan vacíos para no repetirlos.
        for (const id of missing) {
            known.set(id, { Id: id });
        }

        for (const item of response.Items ?? []) {
            known.set(item.Id, item);
        }

        done();
    }).catch(() => {
        failedAt = Date.now();
    }).finally(() => {
        if (pendingKey === key) {
            pendingKey = '';
        }
    });
}

export async function toggleFavorite(id: string): Promise<boolean> {
    const info = heroInfo(id);
    const user = currentUserId();
    const api = window.ApiClient;
    const before = info?.UserData?.IsFavorite === true;

    if (!info || !user || !api?.updateFavoriteStatus) {
        return before;
    }

    await api.updateFavoriteStatus(user, id, !before);
    info.UserData = { ...info.UserData, IsFavorite: !before };
    return !before;
}

export function logoUrl(info: HeroInfo | null): string | null {
    const id = info?.ImageTags?.Logo ? info.Id : info?.ParentLogoItemId;
    return id && window.ApiClient
        ? `${window.ApiClient.getUrl('Items')}/${id}/Images/Logo?maxWidth=640&maxHeight=240&quality=90`
        : null;
}

/** Solo se aceptan identificadores de YouTube; nunca se incrusta otra URL. */
export function trailerId(info: HeroInfo | null): string | null {
    for (const trailer of info?.RemoteTrailers ?? []) {
        const match = /^https?:\/\/(?:www\.|m\.)?(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/)|youtu\.be\/)([\w-]{11})(?![\w-])/
            .exec(trailer.Url ?? '');

        if (match) {
            return match[1];
        }
    }

    return null;
}
