// Bundled rates CSV templates. Each one is a model written through formatRatesCsv, so the text is exactly what the
// reader accepts. Browser-safe.
import { fail } from './public-author-core.mjs';
import { formatRatesCsv } from './public-author-rates.mjs';

const rate = (name, category, from, through, current, proposed, source) => ({ name, category, from, through, current, proposed, source });
const kase = (kind, name, category, date, expected, source = '') => ({ kind, name, category, date, expected, source });

const MODELS = {
  conservation: {
    description: 'Conservation charges: one category rises on 2026-09-01; five earlier promises (and the new amount) are named cases.',
    model: {
      title: 'Conservation charges', currency: 'USD', categoryField: 'category', dateField: 'serviceDate',
      source: 'Conservation Charges Schedule, 2026 edition',
      rates: [
        rate('press-2025', 'press', '2025-01-01', '2025-12-31', 550, 550, 'Conservation Charges Schedule 2025, item 4 (press copies)'),
        rate('press-2026', 'press', '2026-01-01', '2026-08-31', 600, 600, 'Conservation Charges Schedule 2026, item 4 (press copies)'),
        rate('press-amended', 'press', '2026-09-01', null, 600, 725, 'Conservation Charges Schedule 2026, item 4, as amended by Amendment 3'),
        rate('print-all', 'print', '2025-01-01', null, 400, 400, 'Conservation Charges Schedule 2026, item 5 ("print" copies)'),
        rate('map-all', 'map', '2025-01-01', null, 300, 300, 'Conservation Charges Schedule 2026, item 6 (maps and plans)'),
      ],
      cases: [
        kase('protected', 'Press copy in 2025', 'press', '2025-06-15', 550),
        kase('protected', 'Press copy in March 2026', 'press', '2026-03-10', 600),
        kase('protected', 'Press copy on the last day before the change', 'press', '2026-08-31', 600),
        kase('protected', 'Print copy in September 2026', 'print', '2026-09-16', 400),
        kase('protected', 'Map in September 2026', 'map', '2026-09-16', 300),
        kase('expected', 'Press copy, 16 September 2026', 'press', '2026-09-16', 725, 'Amendment 3 raises the press rate from 1 September 2026'),
      ],
    },
  },
  museum: {
    description: 'Museum admission: two tickets rise during 2026; Unicode and quoted text are shown in the categories and sources.',
    model: {
      title: 'Museum admission', currency: 'USD', categoryField: 'ticket', dateField: 'visitDate',
      source: '',
      rates: [
        rate('adult-2025', 'adult', '2025-01-01', '2025-12-31', 1200, 1200, 'Admission Tariff 2025, s.1'),
        rate('adult-2026', 'adult', '2026-01-01', '2026-06-30', 1200, 1200, 'Admission Tariff 2026, s.1'),
        rate('adult-amended', 'adult', '2026-07-01', null, 1200, 1350, 'Admission Tariff 2026, s.1, as amended by Amendment 2'),
        rate('child-all', 'child', '2025-01-01', null, 600, 600, 'Admission Tariff 2026, s.2 (under 12, "free" with an adult on Sundays)'),
        rate('student-all', 'Étudiant', '2025-01-01', null, 800, 900, 'Admission Tariff 2026, s.3 (étudiants, sur présentation de la carte)'),
      ],
      cases: [
        kase('protected', 'Adult ticket in 2025', 'adult', '2025-08-01', 1200),
        kase('protected', 'Child ticket', 'child', '2026-09-16', 600),
        kase('expected', 'Adult ticket from July 2026', 'adult', '2026-07-15', 1350),
        kase('expected', 'Étudiant ticket', 'Étudiant', '2026-02-01', 900),
      ],
    },
  },
  minimal: {
    description: 'The smallest valid file: one category, one proposed increase and the case that shows it.',
    model: {
      title: 'Flat fee schedule', currency: 'USD', categoryField: 'category', dateField: 'date',
      source: '',
      rates: [rate('standard-all', 'standard', null, null, 1000, 1200, 'Fee Schedule 1.1')],
      cases: [kase('expected', 'Standard fee rises', 'standard', '2026-06-01', 1200)],
    },
  },
  fulfillment: {
    description: 'Fulfillment rates: the standard service rate is proposed to fall from 12.00 to 10.00 in 2026; the priority rate is a protected case that must stay at 18.00.',
    eol: '\r\n',
    model: {
      title: 'Fulfillment rates', currency: 'USD', categoryField: 'service', dateField: 'serviceDate',
      source: '',
      rates: [
        rate('standard', 'standard', '2026-01-01', '2026-12-31', 1200, 1000, 'Annual service rate card, standard service.'),
        rate('priority', 'priority', '2026-01-01', '2026-12-31', 1800, 1800, 'Annual service rate card, priority service.'),
      ],
      cases: [
        kase('expected', 'standard-price', 'standard', '2026-07-01', 1000),
        kase('protected', 'keep-priority', 'priority', '2026-07-01', 1800),
      ],
    },
  },
};

export const DEFAULT_TEMPLATE = 'conservation';
// The template that `typed-template` prints when no name is given (the public CLI only; the browser keeps DEFAULT_TEMPLATE).
export const CLI_DEFAULT_TEMPLATE = 'fulfillment';
export const templateNames = () => Object.keys(MODELS);
export const templateInfo = () => Object.entries(MODELS).map(([name, t]) => ({ name, title: t.model.title, description: t.description }));

// The model of a template, on a fresh object.
export function templateModel(name = DEFAULT_TEMPLATE) {
  if (!Object.hasOwn(MODELS, name)) fail('UNKNOWN_TEMPLATE', `no template named ${JSON.stringify(name)}; the templates are ${templateNames().join(', ')}`, { templates: templateNames() });
  return JSON.parse(JSON.stringify(MODELS[name].model));
}

// The line ending of a template's CSV: CRLF for a template that declares it, otherwise line feed.
export const templateEol = (name) => {
  templateModel(name);
  return MODELS[name].eol ?? '\n';
};

// The CSV text of a template. A template may end its lines with CRLF (`eol`); the others keep line feeds.
export const ratesTemplate = (name = DEFAULT_TEMPLATE) => formatRatesCsv(templateModel(name), { eol: templateEol(name) });
