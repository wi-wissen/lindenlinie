// Vor dem ersten Zeichnen, damit nichts hell aufblitzt.
window.applyTheme = () => {
  const choice = localStorage.getItem('theme') ?? 'auto';
  const dark = choice === 'dark' || (choice === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  return dark;
};
window.applyTheme();
