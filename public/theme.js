// Vor dem ersten Zeichnen, damit nichts hell aufblitzt.
window.applyTheme = () => {
  const choice = localStorage.getItem('theme') ?? 'auto';
  const dark = choice === 'dark' || (choice === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  // Android färbt damit seine Leisten. Gleiche Werte wie --bg in style.css.
  document.querySelector('meta[name=theme-color]').content = dark ? '#16181c' : '#ffffff';
  return dark;
};
window.applyTheme();
