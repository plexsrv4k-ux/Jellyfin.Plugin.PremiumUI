import { create } from '../core/dom';
import { t } from '../core/i18n';
import { applyDesign, shouldReduceMotion } from '../core/config';
import { onNavigate } from '../core/router';
import { saveUserTheme, THEMES, userTheme } from '../core/userTheme';
import type { HomeConfig, PremiumUiConfig } from '../types';
import { classifySection, normalizeTitle } from './classify';
import { currentUserId, heroInfo, loadHeroInfo, logoUrl, toggleFavorite, trailerId } from './heroInfo';

export interface HeroController {
    readonly element: HTMLElement;
    update(sections: HTMLElement[], config: PremiumUiConfig, options?: HeroOptions): void;
    destroy(): void;
}

export interface HeroOptions {
    /** Ignora "Contenido destacado": la biblioteca usa sus propias tarjetas. */
    ignoreSource?: boolean;
    /** Texto superior del hero cuando no hay `.sectionTitle` (bibliotecas). */
    label?: string;
}

interface HeroSource {
    card: HTMLElement;
    section: HTMLElement;
    label: string;
}

const DEFAULT_ITEMS = 12;
const MAX_ITEMS = 20;
const ROTATE_MS = 9000;
const SWIPE_MIN = 48;
const API_RETRY_MS = 30_000;
const TRAILER_DELAY_MS = 3000;
const TRAILER_ROTATE_MS = 45_000;
const TRAILER_MIN_WIDTH = 800;
const TRAILER_ORIGIN = 'https://www.youtube-nocookie.com';

/**
 * Hero cinematográfico construido a partir de las tarjetas que Jellyfin ya
 * cargó o de la API, según la fuente elegida en el panel.
 *
 * Es un carrusel de sugerencias: rota entre varias tarjetas de las secciones
 * habilitadas y cualquier clic (o Enter) fuera de sus controles abre la ficha
 * del elemento mostrado.
 */
export function createHero(container: HTMLElement): HeroController {
    const seed = Math.random();
    const element = create('section', 'pui-hero');
    element.hidden = true;
    element.setAttribute('aria-hidden', 'true');
    element.setAttribute('role', 'region');
    element.setAttribute('tabindex', '0');

    const layers = [
        create('div', 'pui-hero-image'),
        create('div', 'pui-hero-image')
    ];
    const slides = create('div', 'pui-hero-slides');
    slides.setAttribute('aria-hidden', 'true');
    slides.append(...layers);

    const shade = create('div', 'pui-hero-shade');
    shade.setAttribute('aria-hidden', 'true');

    const body = create('div', 'pui-hero-body');
    const kicker = create('p', 'pui-hero-kicker');
    const title = create('h2', 'pui-hero-title');
    const meta = create('p', 'pui-hero-meta');
    const logo = create('img', 'pui-hero-logo');
    logo.alt = '';
    logo.hidden = true;
    // El título sigue en el DOM para lectores de pantalla; si el logo no carga,
    // vuelve a mostrarse.
    logo.addEventListener('load', () => setLogoVisible(true));
    logo.addEventListener('error', () => setLogoVisible(false));
    const facts = create('p', 'pui-hero-facts');
    facts.hidden = true;
    const overview = create('p', 'pui-hero-overview');
    overview.hidden = true;

    const actions = create('div', 'pui-hero-actions');

    const play = create('button', 'pui-hero-button pui-hero-play');
    play.type = 'button';
    const playIcon = create('span', 'material-icons', 'play_arrow');
    playIcon.setAttribute('aria-hidden', 'true');
    const playLabel = create('span', 'pui-hero-label', t('play'));
    play.append(playIcon, playLabel);

    const more = create('button', 'pui-hero-button pui-hero-more');
    more.type = 'button';
    const moreIcon = create('span', 'material-icons', 'info');
    moreIcon.setAttribute('aria-hidden', 'true');
    const moreLabel = create('span', 'pui-hero-label', t('more'));
    more.append(moreIcon, moreLabel);

    const favorite = create('button', 'pui-hero-button pui-hero-more pui-hero-favorite');
    favorite.type = 'button';
    favorite.hidden = true;
    favorite.title = t('favorite');
    favorite.setAttribute('aria-label', t('favorite'));
    const favoriteIcon = create('span', 'material-icons', 'favorite_border');
    favoriteIcon.setAttribute('aria-hidden', 'true');
    favorite.append(favoriteIcon);

    actions.append(play, more, favorite);
    body.append(kicker, logo, title, meta, facts, overview, actions);

    const theme = create('select', 'pui-hero-theme');
    theme.hidden = true;
    theme.title = t('theme');
    theme.setAttribute('aria-label', t('theme'));

    for (const [value, label] of [['', t('serverTheme')], ...Object.entries(THEMES)]) {
        const option = create('option', undefined, label);
        option.value = value;
        theme.append(option);
    }

    // Contenedor nativo de Jellyfin: al insertarlo como HTML, su polyfill de
    // componentes le conecta el gestor de `data-action="play"`.
    const playHost = create('div', 'pui-hero-play-host');
    playHost.hidden = true;
    playHost.innerHTML = '<div is="emby-itemscontainer"></div>';

    const prev = create('button', 'pui-hero-nav pui-hero-prev');
    prev.type = 'button';
    prev.hidden = true;
    prev.setAttribute('aria-label', t('previous'));
    const prevIcon = create('span', 'material-icons', 'chevron_left');
    prevIcon.setAttribute('aria-hidden', 'true');
    prev.append(prevIcon);

    const next = create('button', 'pui-hero-nav pui-hero-next');
    next.type = 'button';
    next.hidden = true;
    next.setAttribute('aria-label', t('next'));
    const nextIcon = create('span', 'material-icons', 'chevron_right');
    nextIcon.setAttribute('aria-hidden', 'true');
    next.append(nextIcon);

    const dots = create('div', 'pui-hero-dots');
    dots.hidden = true;

    element.append(slides, shade, body, prev, next, dots, theme, playHost);

    container.insertBefore(element, container.firstChild);

    let sources: HeroSource[] = [];
    let index = 0;
    let listKey = '';
    let renderedKey = '';
    let activeLayer = 0;
    let timer = 0;
    let paused = false;
    let reduceMotion = false;
    let preload = true;
    let warnedSource = '';
    let touchStart: { x: number; y: number } | null = null;

    // Fuentes de biblioteca completa ("Aleatorio", "Películas", "Series"): se
    // piden a la API y se cachean hasta que cambian la fuente o el presupuesto.
    let lastSections: HTMLElement[] = [];
    let lastConfig: PremiumUiConfig | null = null;
    let lastOptions: HeroOptions | undefined;
    let apiSources: HeroSource[] = [];
    let apiKey = '';
    let apiToken = 0;
    let apiFailedAt = 0;
    let trailerTimer = 0;
    let trailerFrame: HTMLIFrameElement | null = null;

    const current = (): HeroSource | null => sources[index] ?? null;

    const openDetails = (): void => {
        const card = current()?.card;

        if (!card) {
            return;
        }

        const link = card.querySelector<HTMLAnchorElement>('a[href]');
        const id = card.dataset.id;
        const serverId = card.dataset.serverid;

        if (id && window.Dashboard?.navigate) {
            const query = 'details?id=' + encodeURIComponent(id)
                + (serverId ? '&serverId=' + encodeURIComponent(serverId) : '');
            window.Dashboard.navigate(query);
            return;
        }

        if (link) {
            link.click();
            return;
        }

        card.querySelector<HTMLElement>('.cardImageContainer')?.click();
    };

    play.addEventListener('click', () => {
        const card = current()?.card;

        if (!card) {
            return;
        }

        const action = card.querySelector<HTMLElement>('.cardOverlayFab-primary')
            ?? card.querySelector<HTMLElement>('[data-action="resume"], [data-action="play"]');

        if (action) {
            action.click();
        } else {
            playFromApi(card);
        }
    });

    favorite.addEventListener('click', () => {
        const id = current()?.card.dataset.id;

        if (!id || favorite.disabled) {
            return;
        }

        favorite.disabled = true;
        toggleFavorite(id).catch((error) => {
            console.warn('[PremiumUI] no se pudo cambiar el favorito', error);
        }).finally(() => {
            favorite.disabled = false;
            renderInfo();
        });
    });

    theme.addEventListener('change', () => {
        saveUserTheme(theme.value);

        if (lastConfig) {
            applyDesign(lastConfig);
        }
    });

    /**
     * Las tarjetas de la API no tienen botón nativo. Se coloca una equivalente
     * en un contenedor de Jellyfin y se pulsa: reproduce con su propio gestor.
     * Si nadie atiende el clic, burbujea hasta el hero y abre la ficha.
     */
    function playFromApi(card: HTMLElement): void {
        const position = heroInfo(card.dataset.id)?.UserData?.PlaybackPositionTicks ?? 0;
        const proxy = create('button', 'card itemAction');
        const isSeries = card.dataset.type === 'Series';
        proxy.type = 'button';
        proxy.dataset.id = card.dataset.id;
        proxy.dataset.serverid = card.dataset.serverid ?? '';
        proxy.dataset.type = card.dataset.type;
        proxy.dataset.isfolder = String(isSeries);
        proxy.dataset.positionticks = String(position);
        proxy.dataset.action = position > 0 ? 'resume' : 'play';

        if (!isSeries) {
            proxy.dataset.mediatype = 'Video';
        }

        playHost.firstElementChild?.replaceChildren(proxy);
        proxy.click();
        proxy.remove();
    }

    more.addEventListener('click', openDetails);

    // Clic en cualquier zona del hero (salvo sus propios controles) abre la ficha.
    element.addEventListener('click', (event) => {
        const target = event.target as HTMLElement | null;

        if (target && typeof target.closest === 'function' && target.closest('button:not(.itemAction), a, select')) {
            return;
        }

        openDetails();
    });

    element.addEventListener('keydown', (event) => {
        if (event.target !== element) {
            return;
        }

        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openDetails();
        } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            goTo(index + 1);
        } else if (event.key === 'ArrowLeft') {
            event.preventDefault();
            goTo(index - 1);
        }
    });

    prev.addEventListener('click', () => goTo(index - 1));
    next.addEventListener('click', () => goTo(index + 1));

    element.addEventListener('pointerenter', () => setPaused(true));
    element.addEventListener('pointerleave', () => setPaused(false));
    element.addEventListener('focusin', () => setPaused(true));
    element.addEventListener('focusout', (event) => {
        const related = event.relatedTarget as Node | null;

        if (!related || !element.contains(related)) {
            setPaused(false);
        }
    });

    // Swipe horizontal en móvil, sin bloquear el desplazamiento vertical.
    element.addEventListener('touchstart', (event) => {
        const touch = event.touches[0];

        touchStart = touch ? { x: touch.clientX, y: touch.clientY } : null;
    }, { passive: true });

    element.addEventListener('touchend', (event) => {
        const start = touchStart;
        const touch = event.changedTouches[0];

        touchStart = null;

        if (!start || !touch || sources.length < 2) {
            return;
        }

        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;

        if (Math.abs(dx) < SWIPE_MIN || Math.abs(dx) < Math.abs(dy) * 1.5) {
            return;
        }

        goTo(dx < 0 ? index + 1 : index - 1);
    }, { passive: true });

    const onVisibility = (): void => {
        schedule();
        scheduleTrailer();
    };
    document.addEventListener('visibilitychange', onVisibility);
    // Al salir de Inicio (o empezar a reproducir) el tráiler debe callar.
    const stopNavigation = onNavigate(() => {
        if (!isOnScreen()) {
            stopTrailer();
        } else if (!trailerFrame && !trailerTimer) {
            scheduleTrailer();
        }
    });

    function setPaused(value: boolean): void {
        paused = value;
        schedule();
    }

    function goTo(target: number): void {
        if (sources.length === 0) {
            return;
        }

        index = ((target % sources.length) + sources.length) % sources.length;
        render();
        schedule();
    }

    function schedule(): void {
        if (timer) {
            window.clearTimeout(timer);
            timer = 0;
        }

        if (reduceMotion || paused || document.hidden || sources.length < 2) {
            return;
        }

        timer = window.setTimeout(() => {
            timer = 0;
            goTo(index + 1);
        }, trailerFrame?.classList.contains('is-playing') ? TRAILER_ROTATE_MS : ROTATE_MS);
    }

    function isOnScreen(): boolean {
        const page = element.closest('.page');
        return element.isConnected && !element.hidden && !page?.classList.contains('hide')
            && /^#?\/?(?:home|$|\?)/.test(window.location.hash);
    }

    function stopTrailer(): void {
        window.clearTimeout(trailerTimer);
        trailerTimer = 0;
        trailerFrame?.remove();
        trailerFrame = null;
    }

    /**
     * El tráiler permanece invisible hasta que YouTube confirma que se está
     * reproduciendo: así un vídeo bloqueado nunca muestra su error.
     */
    function onTrailerMessage(event: MessageEvent): void {
        if (!trailerFrame || event.origin !== TRAILER_ORIGIN || event.source !== trailerFrame.contentWindow) {
            return;
        }

        try {
            const data = JSON.parse(String(event.data)) as { event?: string; info?: { playerState?: number } | null };

            if (data.event === 'onError') {
                stopTrailer();
                schedule();
            } else if (data.info?.playerState === 1 && !trailerFrame.classList.contains('is-playing')) {
                trailerFrame.classList.add('is-playing');
                schedule();
            }
        } catch {
            // Mensaje ajeno al protocolo del reproductor.
        }
    }

    window.addEventListener('message', onTrailerMessage);

    function scheduleTrailer(): void {
        stopTrailer();

        const id = lastConfig?.home.heroTrailers
            ? trailerId(heroInfo(current()?.card.dataset.id))
            : null;

        if (!id || reduceMotion || document.hidden || window.innerWidth < TRAILER_MIN_WIDTH || !isOnScreen()) {
            return;
        }

        trailerTimer = window.setTimeout(() => {
            trailerTimer = 0;

            if (!isOnScreen()) {
                return;
            }

            const frame = create('iframe', 'pui-hero-trailer');
            frame.allow = 'autoplay; encrypted-media';
            // YouTube exige el origen; Jellyfin lo oculta en toda la página.
            frame.referrerPolicy = 'strict-origin-when-cross-origin';
            frame.tabIndex = -1;
            frame.src = `${TRAILER_ORIGIN}/embed/${id}`
                + `?autoplay=1&mute=1&controls=0&playsinline=1&rel=0&loop=1&playlist=${id}`
                + `&enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}`;
            // Pide al reproductor que informe de su estado.
            frame.addEventListener('load', () => {
                frame.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 1 }), TRAILER_ORIGIN);
            });
            trailerFrame = frame;
            slides.append(frame);
        }, TRAILER_DELAY_MS);
    }

    function setLogoVisible(visible: boolean): void {
        logo.hidden = !visible;
        title.classList.toggle('pui-hero-title-hidden', visible);
    }

    /** Sinopsis, puntuación, logo y favorito del título mostrado. */
    function renderInfo(): void {
        const info = lastConfig?.home.heroDetails ? heroInfo(current()?.card.dataset.id) : null;
        const parts: string[] = [];

        if (info?.CommunityRating) {
            parts.push(`★ ${info.CommunityRating.toFixed(1)}`);
        }

        if (info?.OfficialRating) {
            parts.push(info.OfficialRating);
        }

        if (info?.Genres?.length) {
            parts.push(info.Genres.slice(0, 3).join(', '));
        }

        setText(facts, parts.join('  ·  '));
        facts.hidden = parts.length === 0;
        // La sinopsis puede traer HTML del proveedor: solo interesa su texto.
        setText(overview, info?.Overview
            ? new DOMParser().parseFromString(info.Overview, 'text/html').body.textContent ?? ''
            : '');
        overview.hidden = !overview.textContent;

        const url = logoUrl(info);

        if (!url) {
            logo.removeAttribute('src');
            setLogoVisible(false);
        } else if (logo.getAttribute('src') !== url) {
            setLogoVisible(false);
            logo.src = url;
        }

        const liked = info?.UserData?.IsFavorite === true;
        favorite.hidden = !info?.UserData || !window.ApiClient?.updateFavoriteStatus;
        favorite.setAttribute('aria-pressed', String(liked));
        setText(favoriteIcon, liked ? 'favorite' : 'favorite_border');
    }

    function showImage(url: string, immediate: boolean): void {
        if (immediate) {
            layers[activeLayer]?.classList.remove('is-active');
            layers[1 - activeLayer]?.classList.remove('is-active');
            activeLayer = 0;
            const layer = layers[0];

            if (layer) {
                layer.style.backgroundImage = `url("${escapeCssUrl(url)}")`;
                layer.classList.add('is-active');
            }

            return;
        }

        const incoming = layers[1 - activeLayer];
        const outgoing = layers[activeLayer];

        if (!incoming || !outgoing) {
            return;
        }

        incoming.style.backgroundImage = `url("${escapeCssUrl(url)}")`;
        incoming.classList.add('is-active');
        outgoing.classList.remove('is-active');
        activeLayer = 1 - activeLayer;
    }

    function render(): void {
        const item = current();

        if (!item) {
            return;
        }

        const cardImage = item.card.querySelector<HTMLElement>('.cardImageContainer');
        const name = item.card.querySelector('.cardText-first')?.textContent?.trim()
            || cardImage?.getAttribute('aria-label')?.trim()
            || '';
        const sectionTitle = item.label;
        // La precarga decide si el hero pide una imagen en alta resolución o
        // reutiliza la de la tarjeta: entra en la clave para que el cambio se
        // aplique sin esperar a que rote la diapositiva.
        const key = `${item.card.dataset.id ?? ''}|${sectionTitle}|${eventKey(item.card)}|${preload ? 'hi' : 'lo'}`;

        syncDots();

        if (key === renderedKey) {
            return;
        }

        const first = renderedKey === '';
        renderedKey = key;

        element.hidden = false;
        element.removeAttribute('aria-hidden');
        element.setAttribute('aria-label', name ? `${t('suggestions')}: ${name}` : 'Premium UI');

        const sourceImage = cardImage ? imageSource(cardImage) : null;

        if (sourceImage) {
            const heroImage = preload ? highResolution(sourceImage) : sourceImage;
            showImage(heroImage, first);
        }

        title.textContent = name;
        title.hidden = name.length === 0;

        kicker.textContent = sectionTitle;
        kicker.hidden = sectionTitle.length === 0;

        const secondary = item.card.querySelector('.cardText-secondary')?.textContent?.trim() ?? '';
        meta.textContent = secondary;
        meta.hidden = secondary.length === 0;

        const playTitle = item.card
            .querySelector('[data-action="play"], [data-action="resume"]')
            ?.getAttribute('title')?.trim();
        playLabel.textContent = playTitle || t('play');
        renderInfo();
        scheduleTrailer();

        if (sourceImage && preload) {
            preloadNext();
        }
    }

    function preloadNext(): void {
        if (sources.length < 2) {
            return;
        }

        const upcoming = sources[(index + 1) % sources.length];
        const cardImage = upcoming?.card.querySelector<HTMLElement>('.cardImageContainer');
        const source = cardImage ? imageSource(cardImage) : null;

        if (source) {
            try {
                const image = new window.Image();
                image.src = highResolution(source);
            } catch {
                // Precarga opcional: si el entorno no la soporta, el carrusel sigue.
            }
        }
    }

    function syncDots(): void {
        const multiple = sources.length > 1;
        prev.hidden = !multiple;
        next.hidden = !multiple;
        dots.hidden = !multiple;

        const buttons = dots.children;

        for (let i = 0; i < buttons.length; i += 1) {
            const button = buttons[i] as HTMLElement;
            const active = i === index;
            button.classList.toggle('is-active', active);

            if (active) {
                button.setAttribute('aria-current', 'true');
            } else {
                button.removeAttribute('aria-current');
            }
        }
    }

    function rebuildDots(): void {
        dots.replaceChildren();

        for (let i = 0; i < sources.length; i += 1) {
            const dot = create('button', 'pui-hero-dot');
            dot.type = 'button';
            dot.setAttribute('aria-label', t('slide', i + 1));
            dot.addEventListener('click', () => goTo(i));
            dots.append(dot);
        }
    }

    function hide(): void {
        element.hidden = true;
        element.setAttribute('aria-hidden', 'true');
        renderedKey = '';
        sources = [];
        listKey = '';
        schedule();
        stopTrailer();
    }

    function update(sections: HTMLElement[], config: PremiumUiConfig, options?: HeroOptions): void {
        lastSections = sections;
        lastConfig = config;
        lastOptions = options;

        if (!config.home.heroEnabled) {
            hide();
            return;
        }

        const source = config.home.heroSource;
        const budget = heroBudget(config.home);
        theme.hidden = !config.home.userThemes;
        theme.value = userTheme(config);

        const usesApi = !options?.ignoreSource
            && (source === 'random' || source === 'movies' || source === 'series')
            && Boolean(window.ApiClient);
        let found: HeroSource[] = [];

        if (usesApi) {
            const key = `${source}|${budget}|${window.ApiClient?.serverId?.() ?? ''}|${currentUserId()}`;
            const retry = apiFailedAt > 0 && Date.now() - apiFailedAt > API_RETRY_MS;

            if (key !== apiKey || retry) {
                apiKey = key;
                apiFailedAt = 0;
                apiSources = [];
                const token = ++apiToken;

                void fetchHeroItems(source, budget).then((items) => {
                    if (token !== apiToken) {
                        return;
                    }

                    apiSources = items;
                    update(lastSections, lastConfig ?? config, lastOptions);
                }).catch(() => {
                    if (token === apiToken) {
                        apiFailedAt = Date.now();
                        apiSources = [];
                        update(lastSections, lastConfig ?? config, lastOptions);
                    }
                });
            }

            // Mientras llega la respuesta (o si la API falla) se usa lo que ya
            // está cargado en Inicio, para no dejar el hero vacío.
            found = apiSources.length > 0
                ? apiSources
                : collectSources(sections, config.home, seed, options);
        } else {
            apiKey = '';
            apiSources = [];
            found = collectSources(sections, config.home, seed, options);
        }

        if (found.length === 0) {
            if (warnedSource !== config.home.heroSource) {
                warnedSource = config.home.heroSource;
                console.info('[PremiumUI] El hero no tiene contenido para la fuente', config.home.heroSource);
            }

            hide();
            return;
        }

        reduceMotion = shouldReduceMotion(config);
        preload = config.performance.preload;

        const nextKey = found.map((source) => source.card.dataset.id ?? '').join('|');

        if (nextKey !== listKey) {
            const currentId = current()?.card.dataset.id;
            sources = found;
            listKey = nextKey;

            const keep = currentId
                ? sources.findIndex((source) => source.card.dataset.id === currentId)
                : -1;

            index = keep >= 0 ? keep : 0;
            renderedKey = '';
            rebuildDots();
        }

        element.hidden = false;
        render();
        schedule();

        if (config.home.heroDetails || config.home.heroTrailers) {
            const ids = sources.map((entry) => entry.card.dataset.id ?? '').filter(Boolean);
            loadHeroInfo(ids, () => {
                renderInfo();
                scheduleTrailer();
            });
        }

        renderInfo();
    }

    return {
        element,
        update,

        destroy(): void {
            if (timer) {
                window.clearTimeout(timer);
                timer = 0;
            }

            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('message', onTrailerMessage);
            stopNavigation();
            stopTrailer();
            element.remove();
            sources = [];
            listKey = '';
            renderedKey = '';
        }
    };
}

/**
 * Reasignar el mismo texto también es una mutación del DOM y volvería a
 * despertar al observer de Inicio sin fin.
 */
function setText(element: HTMLElement, value: string): void {
    if (element.textContent !== value) {
        element.textContent = value;
    }
}

function collectSources(
    sections: HTMLElement[],
    home: HomeConfig,
    seed: number,
    options?: HeroOptions
): HeroSource[] {
    // El panel "Elementos por carrusel" define cuántas sugerencias ofrece el hero.
    const budget = Math.min(Math.max(home.itemsPerSection || DEFAULT_ITEMS, 4), MAX_ITEMS);
    const source = home.heroSource;

    // El contenido destacado manda: si se elige Películas, Series, Últimas
    // incorporaciones o Seguir viendo, solo se usan secciones y tarjetas que
    // correspondan. "Aleatorio" reparte entre todas las secciones habilitadas.
    // En una biblioteca (Películas/Series) se usan sus propias tarjetas.
    const candidates = sections
        .filter((section) => options?.ignoreSource || matchesSource(section, source))
        .map((section) => ({
            section,
            label: options?.label?.trim() || sectionTitleOf(section),
            cards: rotate(
                filterCards(cardsIn(section), options?.ignoreSource ? '' : source),
                seed + hashString(sectionTitleOf(section))
            )
        }))
        .filter((entry) => entry.cards.length > 0);

    const ordered = source === 'random'
        ? stableShuffle(candidates, seed)
        : candidates;

    const result: HeroSource[] = [];
    const seen = new Set<string>();
    let added = true;

    while (result.length < budget && added) {
        added = false;

        for (const entry of ordered) {
            const card = entry.cards.shift();

            if (!card) {
                continue;
            }

            added = true;
            const id = card.dataset.id;

            if (!id || seen.has(id)) {
                continue;
            }

            seen.add(id);
            result.push({ card, section: entry.section, label: entry.label });

            if (result.length >= budget) {
                break;
            }
        }
    }

    return result;
}

function matchesSource(section: HTMLElement, source: string): boolean {
    // Los checks "Carruseles" ahora controlan las filas de Inicio. El hero
    // mantiene su propia fuente ("Contenido destacado") y sigue usando las
    // tarjetas ya cargadas aunque su fila esté oculta, para no quedarse con una
    // sola sugerencia cuando se desmarca un carrusel.
    if (source === 'random') {
        return true;
    }

    const kind = classifySection(section);
    const title = normalizeTitle(sectionTitleOf(section));
    const types = cardTypes(section);

    switch (source) {
        case 'latest':
            return kind === 'recent';
        case 'resume':
            return kind === 'continue';
        case 'movies':
            return kind === 'movies'
                || types.includes('Movie')
                || title.includes('pelicula')
                || title.includes('movie');
        case 'series':
            return kind === 'series'
                || types.includes('Series')
                || title.includes('serie');
        default:
            return true;
    }
}

function filterCards(cards: HTMLElement[], source: string): HTMLElement[] {
    if (source !== 'movies' && source !== 'series') {
        return cards;
    }

    const type = source === 'movies' ? 'Movie' : 'Series';
    const typed = cards.filter((card) => card.dataset.type === type);

    // Algunas filas de Jellyfin no exponen `data-type` en sus tarjetas. En ese
    // caso se usa la sección completa en lugar de dejar el hero vacío.
    return typed.length > 0 ? typed : cards;
}

function cardTypes(section: HTMLElement): string[] {
    const types = new Set<string>();

    for (const card of section.querySelectorAll<HTMLElement>('.card[data-type]')) {
        const type = card.dataset.type;

        if (type) {
            types.add(type);
        }
    }

    return [...types];
}

function sectionTitleOf(section: HTMLElement): string {
    return section.querySelector('.sectionTitle')?.textContent?.trim() ?? '';
}

function cardsIn(section: HTMLElement): HTMLElement[] {
    if (section.closest('.hide')) {
        return [];
    }

    return Array.from(section.querySelectorAll<HTMLElement>('.card[data-id]')).filter((card) => {
        if (card.classList.contains('hide') || card.closest('.hide') || card.dataset.type === 'CollectionFolder') {
            return false;
        }

        const image = card.querySelector<HTMLElement>('.cardImageContainer');
        return image !== null && imageSource(image) !== null;
    });
}

function eventKey(card: HTMLElement): string {
    return card.querySelector<HTMLAnchorElement>('a[href]')?.getAttribute('href') ?? '';
}

function imageSource(element: HTMLElement): string | null {
    const dataSrc = element.getAttribute('data-src');

    if (dataSrc) {
        return dataSrc;
    }

    // Las tarjetas de las bibliotecas de Jellyfin 12.4 pintan un `<img>` en
    // lugar de usar `data-src`; el hero reutiliza esa misma imagen.
    const image = element.querySelector<HTMLImageElement>('img[src], img[data-src]');
    const src = image?.getAttribute('data-src') || image?.getAttribute('src') || image?.currentSrc;

    if (src && !src.startsWith('data:')) {
        return src;
    }

    const match = /url\(["']?(.+?)["']?\)/.exec(element.style.backgroundImage);
    return match?.[1] ?? null;
}

/**
 * Reutiliza la misma imagen de la tarjeta, ya en caché, pidiendo una resolución
 * mayor para que el hero no se vea pixelado.
 */
function highResolution(source: string): string {
    try {
        const url = new URL(source, window.location.href);

        if (url.pathname.includes('/Images/')) {
            url.searchParams.delete('maxWidth');
            url.searchParams.delete('maxHeight');
            // En móvil 720p basta y ahorra datos y trabajo al servidor.
            const small = window.innerWidth <= 800;
            url.searchParams.set('fillWidth', small ? '1280' : '1920');
            url.searchParams.set('fillHeight', small ? '720' : '1080');
            url.searchParams.set('quality', '90');
        }

        return url.href;
    } catch {
        return source;
    }
}

function escapeCssUrl(url: string): string {
    return url.replace(/["\\\n\r]/g, '\\$&');
}

/** Rota el orden sin perderlo: cada visita empieza por un elemento distinto. */
function rotate<T>(values: T[], seed: number): T[] {
    if (values.length < 2) {
        return values;
    }

    const offset = Math.floor(pseudoRandom(seed) * values.length);
    return [...values.slice(offset), ...values.slice(0, offset)];
}

function hashString(value: string): number {
    let hash = 0;

    for (let index = 0; index < value.length; index += 1) {
        hash = (hash * 31 + value.charCodeAt(index)) % 100000;
    }

    return hash;
}

function stableShuffle<T>(values: T[], seed: number): T[] {
    return values
        .map((value, index) => ({ value, rank: pseudoRandom(seed + index * 0.6180339887) }))
        .sort((a, b) => a.rank - b.rank)
        .map((entry) => entry.value);
}

function pseudoRandom(value: number): number {
    const x = Math.sin(value * 12.9898) * 43758.5453;
    return x - Math.floor(x);
}

function heroBudget(home: HomeConfig): number {
    return Math.min(Math.max(home.itemsPerSection || DEFAULT_ITEMS, 4), MAX_ITEMS);
}

interface ApiItem {
    Id: string;
    Name: string;
    Type: string;
    ProductionYear?: number;
    RunTimeTicks?: number;
    ImageTags?: Record<string, string>;
    BackdropImageTags?: string[];
}

/**
 * "Aleatorio" combina películas y series de toda la biblioteca; "Películas" y
 * "Series" se limitan a su tipo. "Últimas incorporaciones" sigue usando las
 * filas de recientes que Jellyfin ya cargó en Inicio.
 */
async function fetchHeroItems(source: string, budget: number): Promise<HeroSource[]> {
    const types = source === 'movies'
        ? 'Movie'
        : source === 'series'
            ? 'Series'
            : 'Movie,Series';
    const user = currentUserId();
    const url = `${itemsUrl()}?Recursive=true`
        + (user ? `&userId=${encodeURIComponent(user)}` : '')
        + `&IncludeItemTypes=${types}`
        + '&SortBy=Random'
        + `&Limit=${budget}`
        + '&Fields=ProductionYear,RunTimeTicks,PrimaryImageAspectRatio'
        + '&EnableImages=true&ImageTypeLimit=1&EnableTotalRecordCount=false';
    const response = await window.ApiClient!.getJSON<{ Items?: ApiItem[] }>(url);

    const result: HeroSource[] = [];

    for (const item of response.Items ?? []) {
        const hero = toHeroSource(item, source);
        if (hero) {
            result.push(hero);
        }
    }

    return result;
}

function toHeroSource(item: ApiItem, source: string): HeroSource | null {
    const image = itemImageUrl(item);

    if (!image) {
        return null;
    }

    const card = document.createElement('div');
    card.className = 'card';
    card.dataset.id = item.Id;
    card.dataset.type = item.Type;

    const serverId = window.ApiClient?.serverId?.();

    if (serverId) {
        card.dataset.serverid = serverId;
    }

    const imageContainer = document.createElement('div');
    imageContainer.className = 'cardImageContainer';
    imageContainer.dataset.src = image;
    imageContainer.setAttribute('aria-label', item.Name);
    card.append(imageContainer);

    const name = document.createElement('div');
    name.className = 'cardText cardText-first';
    name.textContent = item.Name;
    card.append(name);

    const meta = itemMeta(item);

    if (meta) {
        const secondary = document.createElement('div');
        secondary.className = 'cardText cardText-secondary';
        secondary.textContent = meta;
        card.append(secondary);
    }

    const label = source === 'movies'
        ? t('movies')
        : source === 'series'
            ? t('series')
            : item.Type === 'Series' ? t('series') : t('movies');

    return { card, section: card, label };
}

function itemsUrl(): string {
    return window.ApiClient!.getUrl('Items');
}

function itemImageUrl(item: ApiItem): string | null {
    const base = `${itemsUrl()}/${item.Id}/Images/`;
    const path = item.BackdropImageTags && item.BackdropImageTags.length > 0
        ? 'Backdrop/0'
        : item.ImageTags?.Primary
            ? 'Primary/0'
            : item.ImageTags?.Thumb
                ? 'Thumb/0'
                : null;

    if (!path) {
        return null;
    }

    return `${base}${path}?fillWidth=1920&fillHeight=1080&quality=90`;
}

function itemMeta(item: ApiItem): string {
    const parts: string[] = [];

    if (item.ProductionYear) {
        parts.push(String(item.ProductionYear));
    }

    if (item.Type !== 'Series' && item.RunTimeTicks) {
        const minutes = Math.round(item.RunTimeTicks / 600000000);

        if (minutes >= 60) {
            const hours = Math.floor(minutes / 60);
            const rest = minutes % 60;
            parts.push(rest > 0 ? `${hours} h ${rest} min` : `${hours} h`);
        } else if (minutes > 0) {
            parts.push(`${minutes} min`);
        }
    }

    return parts.join(' · ');
}
