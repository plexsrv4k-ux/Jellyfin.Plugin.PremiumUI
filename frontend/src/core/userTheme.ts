import { currentUserId } from '../home/heroInfo';
import type { PremiumUiConfig } from '../types';

export const THEMES: Record<string, string> = {
    cinema: 'Cinema',
    midnight: 'Midnight',
    amoled: 'AMOLED',
    contrast: 'Alto contraste',
    noir: 'Noir',
    aurora: 'Aurora',
    ember: 'Ember'
};

const storageKey = (): string => `premiumui-theme-${currentUserId()}`;

/** Tema elegido por el usuario en este navegador, o vacío si usa el general. */
export function userTheme(config: PremiumUiConfig): string {
    if (!config.home.userThemes) {
        return '';
    }

    try {
        const value = window.localStorage.getItem(storageKey()) ?? '';
        return Object.keys(THEMES).includes(value) ? value : '';
    } catch {
        return '';
    }
}

export function saveUserTheme(value: string): void {
    try {
        if (value) {
            window.localStorage.setItem(storageKey(), value);
        } else {
            window.localStorage.removeItem(storageKey());
        }
    } catch {
        // Sin almacenamiento disponible se conserva el tema general.
    }
}
