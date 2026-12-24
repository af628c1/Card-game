// Small values this browser remembers between visits.
export const store = {
  get(key) {
    try { return localStorage.getItem(`wild-court:${key}`); } catch { return null; }
  },
  set(key, value) {
    try {
      if (value === null) localStorage.removeItem(`wild-court:${key}`);
      else localStorage.setItem(`wild-court:${key}`, value);
    } catch { /* Private browsing: carry on without saving. */ }
  },
};
