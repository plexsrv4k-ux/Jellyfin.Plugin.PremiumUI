// Pruebas de las mejoras 0.33: banner con datos, reproducción, filas extra,
// tema por usuario, recuperación tras fallos y ausencia de bucles.
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const dom = new JSDOM(`<!doctype html><body><div id="indexPage" class="page homePage">
    <div id="homeTab"><div class="sections"><div class="verticalSection"><h2 class="sectionTitle">Mi contenido</h2></div></div></div>
</div></body>`, { url: 'http://localhost/web/#/home', pretendToBeVisual: true });
const { window } = dom;
const { document } = window;

let user = 'ana';
let failSuggestions = true;
let failHero = false;
const requests = [];
const favorites = [];
const navigations = [];
const card = (id, Type = 'Movie') => ({ Id: id, Name: `Título ${id}`, Type, ImageTags: { Primary: 'p' }, BackdropImageTags: ['b'] });
const config = {
    enabled: true, supported: true,
    design: { theme: 'cinema', transparency: 55, heroHeight: 60, cardSize: 'medium', transitionMs: 200, hoverIntensity: 100, accentColor: '#7aa2ff' },
    home: {
        enabled: true, heroEnabled: true, heroSource: 'random', continueWatching: true, recentlyAdded: true, movies: true, series: true,
        recommendations: true, mediaLibraries: true, sectionOrder: ['hero', 'recommendations'], itemsPerSection: 4, recommendationsCount: 12, recentlyAddedCount: 20,
        studioSections: [], heroDetails: true, heroTrailers: true, topRow: true, becauseRow: true, genreRow: true, userThemes: true
    },
    details: { enabled: true },
    performance: { preload: false, lazyLoading: true, cacheMinutes: 10, reducedMotion: 'off' }
};

window.Dashboard = { navigate: (url) => navigations.push(url) };
window.ApiClient = {
    serverId: () => 'srv',
    getCurrentUserId: () => user,
    getUrl: (path) => `http://localhost/${path}`,
    updateFavoriteStatus: async (...args) => { favorites.push(args); },
    getJSON: async (url) => {
        requests.push(url);
        if (url.includes('Bootstrap')) return structuredClone(config);
        if (url.includes('/PremiumUI/Top')) return ['t3', 't1', 'oculto', 't2'];
        if (url.includes('/Suggestions')) { if (failSuggestions) throw new Error('red'); return { Items: [card('s1')] }; }
        if (url.includes('Ids=t3')) return { Items: [card('t1'), card('t2'), card('t3')] };
        if (url.includes('/Similar')) return { Items: ['x1', 'x2', 'x3'].map((id) => card(id)) };
        if (url.includes('Filters=IsPlayed')) return { Items: [{ ...card('v'), Name: 'Cash $& Co' }] };
        if (url.includes('/Genres')) return { Items: [{ Id: 'g', Name: 'Aventura' }] };
        if (url.includes('GenreIds=')) return { Items: ['g1', 'g2', 'g3'].map((id) => card(id)) };
        if (url.includes('Ids=')) {
            return { Items: [{
                Id: `hero-${user}`, Type: 'Movie', Overview: 'Una <b>gran</b> historia', CommunityRating: 8.14, OfficialRating: 'PG-13',
                Genres: ['Drama', 'Acción'], ImageTags: { Logo: 'l' }, UserData: { IsFavorite: false, PlaybackPositionTicks: 42 },
                RemoteTrailers: [{ Url: 'https://evil.test/watch?v=aaaaaaaaaaa' }, { Url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }]
            }] };
        }
        if (url.includes('SortBy=Random')) {
            if (url.includes('Limit=12') || failHero) throw new Error('red');
            return { Items: [card(`hero-${user}`)] };
        }
        throw new Error(`petición inesperada ${url}`);
    }
};

for (const key of ['window', 'document', 'history', 'location', 'HTMLElement', 'MutationObserver', 'CustomEvent', 'Event', 'DOMParser', 'XMLHttpRequest']) {
    Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true });
}
globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
const failures = [];
process.on('unhandledRejection', (reason) => failures.push(reason));

await import(new URL('../../src/Jellyfin.Plugin.PremiumUI/Web/app.js', import.meta.url).href);
await wait(900);

const $ = (selector) => document.querySelector(selector);
const hero = $('.pui-hero');

// Datos del banner.
assert.equal($('.pui-hero-title').textContent, 'Título hero-ana');
assert.equal($('.pui-hero-overview').textContent, 'Una gran historia', 'la sinopsis se muestra como texto');
assert.match($('.pui-hero-facts').textContent, /★ 8\.1.*PG-13.*Drama, Acción/);
assert.match($('.pui-hero-logo').src, /hero-ana\/Images\/Logo/);
$('.pui-hero-logo').dispatchEvent(new window.Event('load'));
assert.equal($('.pui-hero-logo').hidden, false);
$('.pui-hero-logo').dispatchEvent(new window.Event('error'));
assert.equal($('.pui-hero-title').classList.contains('pui-hero-title-hidden'), false, 'sin logo vuelve el título');

// Reproducir: el contenedor de Jellyfin recibe la tarjeta con su acción.
let played = null;
const host = hero.querySelector('[is="emby-itemscontainer"]');
const native = (event) => { played = { ...event.target.dataset }; event.stopPropagation(); };
host.addEventListener('click', native);
$('.pui-hero-play').click();
assert.deepEqual(played, { id: 'hero-ana', serverid: 'srv', type: 'Movie', isfolder: 'false', positionticks: '42', action: 'resume', mediatype: 'Video' });
assert.equal(navigations.length, 0, 'reproducir no abre la ficha');
host.removeEventListener('click', native);
$('.pui-hero-play').click();
assert.equal(navigations.length, 1, 'si Jellyfin no atiende la acción se abre la ficha');

// Favorito.
$('.pui-hero-favorite').click();
await wait(20);
assert.deepEqual(favorites, [['ana', 'hero-ana', true]]);
assert.equal($('.pui-hero-favorite').getAttribute('aria-pressed'), 'true');

// Filas extra: orden, ranking y textos.
const rows = [...document.querySelectorAll('.pui-extra-section')];
assert.deepEqual(rows.map((row) => row.dataset.puiExtraRow), ['top', 'because', 'genre']);
assert.deepEqual([...rows[0].querySelectorAll('[data-item-id]')].map((item) => item.dataset.itemId), ['t3', 't1', 't2'], 'respeta el ranking y omite lo no visible');
assert.ok(rows[1].querySelector('.sectionTitle').textContent.endsWith('Cash $& Co'));
assert.equal(rows[2].querySelector('.sectionTitle').textContent, 'Aventura');

// Sin bucles: con Recomendaciones fallando, Inicio debe quedarse quieto.
let mutations = 0;
const observer = new window.MutationObserver((list) => { mutations += list.length; });
observer.observe($('#homeTab'), { childList: true, subtree: true });
const before = requests.length;
await wait(1200);
assert.equal(mutations, 0, 'Inicio no debe mutar en reposo');
assert.equal(requests.length, before, 'Inicio no debe pedir datos en reposo');

// Tráiler: solo YouTube, sin sonido; se retira al salir de Inicio.
await wait(1800);
const trailer = $('.pui-hero-trailer');
assert.match(trailer?.src ?? '', /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?.*mute=1/);
const say = (data, origin = 'https://www.youtube-nocookie.com') => window.dispatchEvent(
    new window.MessageEvent('message', { data: JSON.stringify(data), origin, source: trailer.contentWindow }));
say({ event: 'infoDelivery', info: { playerState: 1 } }, 'https://evil.test');
assert.equal(trailer.classList.contains('is-playing'), false, 'se ignoran mensajes de otros orígenes');
say({ event: 'infoDelivery', info: { playerState: 1 } });
assert.equal(trailer.classList.contains('is-playing'), true, 'el tráiler se muestra al reproducirse');
window.location.hash = '#/movies';
await wait(150);
assert.equal($('.pui-hero-trailer'), null, 'el tráiler se detiene al salir de Inicio');
window.location.hash = '#/home';

// Recuperación tras el fallo, pasado el plazo de espera.
failSuggestions = false;
const realNow = Date.now;
Date.now = () => realNow() + 31_000;
await window.PremiumUI.refresh(true);
await wait(300);
assert.ok($('.pui-recommendations-section [data-item-id="s1"]'), 'Recomendaciones vuelve cuando se recupera la red');
Date.now = realNow;

// Tema por usuario, por encima del general y sin su acento.
const select = $('.pui-hero-theme');
select.value = 'ember';
select.dispatchEvent(new window.Event('change'));
assert.equal(document.documentElement.dataset.puiTheme, 'ember');
assert.equal(document.documentElement.style.getPropertyValue('--pui-accent'), '');

// Otro usuario: ni títulos, ni favoritos, ni tema del anterior.
user = 'luis';
await window.PremiumUI.refresh(true);
await wait(500);
assert.equal($('.pui-hero-title').textContent, 'Título hero-luis');
assert.equal($('.pui-hero-favorite').getAttribute('aria-pressed'), 'false');
assert.equal(document.documentElement.dataset.puiTheme, 'cinema');

// `Items/Latest` pide lo configurado, no siempre 30.
assert.equal(window.localStorage.getItem('premiumui-latest-limit'), '20');

// Un fallo de la API del banner tampoco provoca un bucle.
failHero = true;
user = 'eva';
await window.PremiumUI.refresh(true);
await wait(500);
const heroFailures = requests.length;
await wait(800);
assert.equal(requests.length, heroFailures, 'el banner espera antes de reintentar');

assert.deepEqual(failures, []);
console.log('extras ok');
process.exit(0);
