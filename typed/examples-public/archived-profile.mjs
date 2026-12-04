// Adapted from a Precedent Loom project implementation of the archived profiles.
// MIT License, Copyright (c) 2026 Precedent Loom contributors.
// Pass this checkout's loadPublicExample and its archived policy loader.
export function archivedProfile(name,loadPublicExample,archivedPolicy) {
  const native=loadPublicExample(name,'profile');
  if(name==='library') return native;
  if(name==='reimbursement') return {mode:'examples',cases:native.cases.map(({facts,expected},i)=>({
    id:`receipt-${i+1}`,facts,expected:{payableCents:expected.payableCents,eligibility:expected.eligibility}
  }))};
  if(name==='rounding'){
    const portfolio=loadPublicExample('reimbursement','profile').cases;
    return {mode:'examples',cases:[...portfolio.map(({facts},i)=>({id:`receipt-${i+1}`,facts})),{
      id:'half-dollar',facts:loadPublicExample(name,'facts'),expected:{payableCents:26}
    }]};
  }
  const before=archivedPolicy(name,'before');
  if(name==='energy'||name==='freight') return {mode:'examples',cases:before.precedents};
  if(name==='calendar') return {mode:'exhaustive',cases:[
    {id:'holiday-at-deadline',facts:{office:'north',filed:'2026-12-23'},expected:{dueOn:'2026-12-28'}},
    {id:'holiday-in-window',facts:{office:'north',filed:'2026-12-24'},expected:{dueOn:'2026-12-29'}},
    ...before.precedents
  ]};
  if(name==='invoice') return {mode:'examples',cases:[native.cases[0],...before.precedents,{
    id:'single-service',facts:{lines:[{category:'service',amount:500}]},expected:{payableCents:500}
  }]};
  throw Error('Unknown archived profile '+name);
}
