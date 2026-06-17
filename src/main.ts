import { loadCargoData } from './data';
import { SceneView } from './scene';
import { holdCapacity } from './placement';
import { containerColor, hexCss } from './colors';
import type { CargoData, Container, Ship } from './types';

const manufacturerSelect = document.getElementById('manufacturer-select') as HTMLSelectElement;
const select = document.getElementById('ship-select') as HTMLSelectElement;
const info = document.getElementById('ship-info') as HTMLDivElement;
const showHidden = document.getElementById('show-hidden') as HTMLInputElement;
const palette = document.getElementById('palette') as HTMLDivElement;
const summaryContent = document.getElementById('summary-content') as HTMLElement;
const clearBtn = document.getElementById('clear-btn') as HTMLButtonElement;
const canvas = document.getElementById('scene') as HTMLCanvasElement;

let data: CargoData;
let view: SceneView;
let selected: Container | null = null;

function currentShip(): Ship {
  // The ship <option> value is the true index into data.Ships, so this stays
  // correct even when the list is filtered down to one manufacturer.
  return data.Ships[Number(select.value)];
}

/** Fill the manufacturer filter: "All Ships" plus each distinct manufacturer, sorted. */
function populateManufacturers(): void {
  const names = [...new Set(data.Ships.map((s) => s.Manufacturer))].sort((a, b) => a.localeCompare(b));
  manufacturerSelect.innerHTML = '';
  const all = document.createElement('option');
  all.value = '';
  all.textContent = 'All Ships';
  manufacturerSelect.appendChild(all);
  for (const name of names) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    manufacturerSelect.appendChild(opt);
  }
}

/** Fill the ship dropdown, honoring the manufacturer filter ('' = no filter). */
function populateShips(): void {
  const filter = manufacturerSelect.value;
  select.innerHTML = '';
  data.Ships.forEach((ship, i) => {
    if (filter && ship.Manufacturer !== filter) return;
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = filter ? ship.Name : `${ship.Name} — ${ship.Manufacturer}`;
    select.appendChild(opt);
  });
}

function visibleHolds(ship: Ship) {
  return showHidden.checked ? ship.Holds : ship.Holds.filter((h) => !h.IsHidden);
}

function update(): void {
  const ship = currentShip();
  view.renderShip(ship, showHidden.checked);
  renderInfo(ship);
  updatePaletteEnabled(ship);
  renderSummary();
}

function renderInfo(ship: Ship): void {
  const holds = visibleHolds(ship);
  const totalSCU = holds.reduce((sum, h) => sum + holdCapacity(h), 0);
  const rows = holds
    .map((h) => {
      const cap = holdCapacity(h);
      const bound = h.Width * h.Height * h.Depth;
      const dims = `${h.Width}&times;${h.Height}&times;${h.Depth}`;
      // For irregular hulls the bounding box overstates usable SCU, so show both.
      const size = cap === bound ? `${dims} = ${cap} SCU` : `${dims} bound &middot; ${cap} SCU usable`;
      const tags = `max ${h.MaxBoxSize}${h.IsHidden ? ', hidden' : ''}`;
      return `<li><b>${h.Name}</b>: ${size} <span class="muted">(${tags})</span></li>`;
    })
    .join('');
  info.innerHTML = `
    <div class="muted">${ship.Manufacturer}</div>
    <div class="cap">Capacity: <b>${totalSCU} SCU</b></div>
    <ul>${rows}</ul>`;
}

function buildPalette(): void {
  palette.innerHTML = '';
  data.Containers.forEach((c) => {
    const btn = document.createElement('button');
    btn.className = 'swatch';
    btn.style.setProperty('--c', hexCss(containerColor(c.Color)));
    btn.innerHTML = `<span class="scu">${c.Size}</span><span class="dim">${c.Width}&times;${c.Height}&times;${c.Length}</span>`;
    btn.addEventListener('click', () => toggleSelect(c, btn));
    palette.appendChild(btn);
  });
}

/** Grey out containers too big for every visible hold (can't go anywhere). */
function updatePaletteEnabled(ship: Ship): void {
  const maxAcross = Math.max(0, ...visibleHolds(ship).map((h) => h.MaxBoxSize));
  data.Containers.forEach((c, i) => {
    const btn = palette.children[i] as HTMLButtonElement;
    const disabled = c.Size > maxAcross;
    btn.classList.toggle('disabled', disabled);
    if (disabled && selected === c) deselect();
  });
}

function toggleSelect(c: Container, btn: HTMLButtonElement): void {
  if (selected === c) {
    deselect();
    return;
  }
  selected = c;
  view.setSelectedContainer(c);
  [...palette.children].forEach((el) => el.classList.remove('active'));
  btn.classList.add('active');
}

function deselect(): void {
  selected = null;
  view.setSelectedContainer(null);
  [...palette.children].forEach((el) => el.classList.remove('active'));
}

function renderSummary(): void {
  const s = view.summary();
  const pct = s.capacity > 0 ? Math.round((s.used / s.capacity) * 100) : 0;
  const counts =
    s.counts
      .map(
        (c) =>
          `<li><span class="dot" style="background:${hexCss(c.color)}"></span><b>${c.count}&times;</b> ${c.name}</li>`,
      )
      .join('') || '<li class="muted">No cargo placed</li>';

  summaryContent.innerHTML = `
    <h2>Load</h2>
    <div class="bar"><div class="fill" style="width:${pct}%"></div></div>
    <div class="nums"><b>${s.used}</b> / ${s.capacity} SCU &middot; <b>${s.free}</b> free</div>
    <ul class="counts">${counts}</ul>`;

  clearBtn.disabled = view.shipBoxCount(currentShip().Holds) === 0;
}

async function main(): Promise<void> {
  data = await loadCargoData();

  populateManufacturers();
  populateShips();

  view = new SceneView(canvas);
  view.onChange = renderSummary;
  buildPalette();

  manufacturerSelect.addEventListener('change', () => {
    populateShips();
    deselect();
    update();
  });
  select.addEventListener('change', () => {
    deselect();
    update();
  });
  showHidden.addEventListener('change', update);
  clearBtn.addEventListener('click', () => {
    const holds = currentShip().Holds;
    if (view.shipBoxCount(holds) === 0) return;
    if (!window.confirm('Clear all cargo from this ship?')) return;
    view.forgetHolds(holds);
    deselect();
    update();
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') deselect();
    else if (e.key === 'r' || e.key === 'R') view.rotateSelection();
  });

  update();
}

main().catch((err: unknown) => {
  console.error(err);
  document.body.innerHTML = `<pre style="color:#ff6b6b;padding:1rem;font-family:monospace;white-space:pre-wrap">${String(
    err,
  )}</pre>`;
});
