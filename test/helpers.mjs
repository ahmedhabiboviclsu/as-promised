export const rule = (id, when, decide, overrides = [], status = 'approved') => ({
  id,
  source: `Source of ${id}.`,
  when,
  then: { decide },
  overrides,
  status,
});

export const derive = (id, when, derived, overrides = [], status = 'approved') => ({
  id,
  source: `Source of ${id}.`,
  when,
  then: { derive: derived },
  overrides,
  status,
});

export const later = (rules, inputs, derived = {}) => ({
  book: { name: 't', inputs, derived, rules, precedents: [] },
  source: '',
});

export const review = (precedents) => ({ candidate: { book: { precedents }, source: '' } });

export const SHIP_INPUTS = {
  service: ['standard', 'priority'],
  arrival: ['on_time', 'late'],
  zone: ['local', 'remote'],
};

export const facts = (service, arrival, zone) => ({ service, arrival, zone });
