import { icon } from '../utils/icons.js';
import { escapeHtml } from '../utils/dom.js';

/** One statistic tile for the dashboard. */
export function statCard({ iconName, label, value, trend, note }) {
  return `
    <article class="stat-card glass lift">
      <div class="stat-card__top">
        <span class="stat-card__icon">${icon(iconName, 20)}</span>
        <span class="trend trend--up">${icon('trendUp', 14)}${escapeHtml(trend)}</span>
      </div>
      <p class="stat-card__value">${escapeHtml(value)}</p>
      <p class="stat-card__label">${escapeHtml(label)}</p>
      <p class="stat-card__note">${escapeHtml(note)}</p>
    </article>`;
}
