// Placeholder blocks shown while a page is "loading".

const block = (cls = '') => `<div class="skeleton ${cls}"></div>`;

export function skeletonPage(kind = 'generic') {
  if (kind === 'dashboard') {
    return `
      <div class="page" aria-busy="true" aria-label="Loading overview">
        ${block('skeleton--hero')}
        <div class="grid grid--stats">${block('skeleton--stat')}${block('skeleton--stat')}${block('skeleton--stat')}${block('skeleton--stat')}</div>
        <div class="grid grid--split">
          <div class="stack">${block('skeleton--card')}${block('skeleton--card')}</div>
          <div class="stack">${block('skeleton--card')}${block('skeleton--card')}</div>
        </div>
      </div>`;
  }
  return `
    <div class="page" aria-busy="true" aria-label="Loading">
      ${block('skeleton--title')}
      ${block('skeleton--card')}
      <div class="grid grid--cards">${block('skeleton--stat')}${block('skeleton--stat')}${block('skeleton--stat')}</div>
    </div>`;
}

export function skeletonCards(count = 6) {
  return `<div class="docs docs--grid" aria-busy="true">${Array.from({ length: count }, () => block('skeleton--doc')).join('')}</div>`;
}
