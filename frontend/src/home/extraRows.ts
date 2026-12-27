import { create } from '../core/dom';
import { t } from '../core/i18n';
import type { HomeConfig } from '../types';
import { currentUserId } from './heroInfo';
import { buildCard, buildScrollButton, ensureScroller, itemsUrl, releaseScroller, requestItems, type RecommendationItem } from './recommendations';

const FAILURE_MS = 60_000;
const MIN_ITEMS = 3;
const FIELDS = '&EnableImages=true&ImageTypeLimit=1&EnableTotalRecordCount=false';

type RowKind = 'top' | 'because' | 'genre';

interface RowData {
    title: string;
    items: RecommendationItem[];
}

interface CacheEntry {
    expires: number;
    data: Promise<RowData | null>;
}

const cache = new Map<string, CacheEntry>();
const LOADERS: Record<RowKind, (user: string) => Promise<RowData | null>> = {
    top: loadTop,
    because: loadBecause,
    genre: loadGenre
};

/**
 * Filas adicionales, siempre al final de Inicio. La fila se inserta solo
 * cuando hay datos: así un fallo no provoca mutaciones ni reintentos en bucle.
 */
export function applyExtraRows(container: HTMLElement, home: HomeConfig): void {
    const user = currentUserId();
    const enabled: Record<RowKind, boolean> = {
        top: home.topRow === true,
        because: home.becauseRow === true,
        genre: home.genreRow === true
    };
    const kinds = Object.keys(enabled) as RowKind[];

    for (const kind of kinds) {
        const key = `${user}|${kind}`;
        const active = home.enabled && user.length > 0 && enabled[kind];
        const row = find(container, kind);

        if (row && (!active || row.dataset.puiExtraKey !== key)) {
            releaseScroller(row);
            row.remove();
        }

        if (!active) {
            container.dataset[`puiExtra${kind}`] = '';
            continue;
        }

        container.dataset[`puiExtra${kind}`] = key;

        void load(key, kind, user).then((data) => {
            // La configuración o la sesión pudieron cambiar mientras tanto.
            if (!data || !container.isConnected || container.dataset[`puiExtra${kind}`] !== key) {
                return;
            }

            render(container, kind, key, data, kinds);
        });
    }
}

function find(container: HTMLElement, kind: RowKind): HTMLElement | null {
    return container.querySelector<HTMLElement>(`section[data-pui-extra-row="${kind}"]`);
}

function load(key: string, kind: RowKind, user: string): Promise<RowData | null> {
    const hit = cache.get(key);

    if (hit && Date.now() < hit.expires) {
        return hit.data;
    }

    const entry: CacheEntry = {
        expires: Date.now() + (window.PremiumUI?.ttlMs ?? 300_000),
        data: LOADERS[kind](user).catch(() => {
            entry.expires = Date.now() + FAILURE_MS;
            return null;
        })
    };
    cache.set(key, entry);
    return entry.data;
}

function render(container: HTMLElement, kind: RowKind, key: string, data: RowData, kinds: RowKind[]): void {
    const signature = data.title + data.items.map((item) => item.Id).join();
    const existing = find(container, kind);

    if (existing?.dataset.puiSignature === signature) {
        return;
    }

    const section = create('section', 'verticalSection pui-extra-section');
    section.dataset.puiExtraRow = kind;
    section.dataset.puiExtraKey = key;
    section.dataset.puiSignature = signature;

    const header = create('div', 'sectionTitleContainer sectionTitleContainer-cards padded-left');
    header.append(create('h2', 'sectionTitle sectionTitle-cards', data.title));

    const buttons = create('div', 'emby-scrollbuttons padded-right');
    buttons.append(
        buildScrollButton('left', 'chevron_left', t('previous')),
        buildScrollButton('right', 'chevron_right', t('next'))
    );

    const row = create('div', 'pui-rec-row padded-left padded-right');
    data.items.forEach((item, index) => {
        const card = buildCard(item);

        if (kind === 'top') {
            const rank = create('span', 'pui-rec-rank', String(index + 1));
            rank.setAttribute('aria-hidden', 'true');
            card.querySelector('.pui-rec-image')?.append(rank);
            card.setAttribute('aria-label', `${index + 1}. ${item.Name}`);
        }

        row.append(card);
    });
    section.append(header, buttons, row);

    if (existing) {
        releaseScroller(existing);
        existing.replaceWith(section);
    } else {
        // Orden estable aunque las respuestas lleguen desordenadas.
        const next = kinds.slice(kinds.indexOf(kind) + 1)
            .map((later) => find(container, later))
            .find((element) => element !== null) ?? null;
        container.insertBefore(section, next);
    }

    ensureScroller(section);
}

async function loadTop(user: string): Promise<RowData | null> {
    const ids = await window.ApiClient!.getJSON<string[]>(window.ApiClient!.getUrl('PremiumUI/Top'));

    if (!Array.isArray(ids) || ids.length === 0) {
        return null;
    }

    // La consulta con `userId` descarta lo que este usuario no puede ver.
    const items = await requestItems(`${itemsUrl()}?Ids=${ids.join(',')}&userId=${encodeURIComponent(user)}${FIELDS}`);
    const position = new Map(ids.map((id, index) => [plain(id), index]));
    items.sort((a, b) => (position.get(plain(a.Id)) ?? 99) - (position.get(plain(b.Id)) ?? 99));
    return finish(t('top'), items.slice(0, 10));
}

async function loadBecause(user: string): Promise<RowData | null> {
    const userId = encodeURIComponent(user);
    const seen = await requestItems(
        `${itemsUrl()}?userId=${userId}&Recursive=true&IncludeItemTypes=Movie&Filters=IsPlayed`
        + `&SortBy=DatePlayed&SortOrder=Descending&Limit=1${FIELDS}`
    );

    if (!seen[0]) {
        return null;
    }

    const items = await requestItems(`${itemsUrl()}/${seen[0].Id}/Similar?userId=${userId}&limit=16`);
    // Función de reemplazo: un título con "$&" no debe interpretarse.
    return finish(t('because').replace('{x}', () => seen[0].Name), items);
}

async function loadGenre(user: string): Promise<RowData | null> {
    const userId = encodeURIComponent(user);
    const response = await window.ApiClient!.getJSON<{ Items?: { Id: string; Name: string }[] }>(
        `${window.ApiClient!.getUrl('Genres')}?userId=${userId}&Recursive=true&IncludeItemTypes=Movie,Series&SortBy=SortName`
    );
    const genres = response.Items ?? [];

    if (genres.length === 0) {
        return null;
    }

    const now = new Date();
    const day = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000);
    const genre = genres[day % genres.length];
    const items = await requestItems(
        `${itemsUrl()}?userId=${userId}&Recursive=true&IncludeItemTypes=Movie,Series`
        + `&GenreIds=${encodeURIComponent(genre.Id)}&SortBy=Random&Limit=16${FIELDS}`
    );
    return finish(genre.Name, items);
}

function finish(title: string, items: RecommendationItem[]): RowData | null {
    return items.length >= MIN_ITEMS ? { title, items } : null;
}

function plain(id: string): string {
    return id.replace(/-/g, '').toLowerCase();
}
