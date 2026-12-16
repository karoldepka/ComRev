/** Where the finished CSS of the picked theme waits for the next page load (written by services/theme.ts). */
export const THEME_BOOT_KEY = 'structable.theme_boot';

/** Runs in <head>, before the first paint: without it a page would flash in the default colours while the app loads. */
export const THEME_BOOT_SCRIPT = `try{var saved=JSON.parse(localStorage.getItem('${THEME_BOOT_KEY}'));\
if(saved)document.documentElement.style.cssText=saved[matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light']}\
catch(error){console.warn('theme: saved colours could not be read',error)}`;
