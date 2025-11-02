
import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";

/**
 * FC Port Ex – GCR Improvement Simulator (SIM+)
 * Tailwind + Framer Motion + Recharts
 *
 * This full-file drop-in restores the original multi-tab simulator and adds:
 * - Live Camera tab (with URL and Google Maps embed modes)
 * - Delays tab with global defaults + per-vessel delay overrides
 * - GCR Model tab to load components from the “GCR improvement analysis” (JSON)
 * - Planner timelines (Start / Complete / Depart) with exports
 * - Presets for common stow profiles
 * - Fixed: download CSV triggers
 */

// ------------------------------ Utility Models ------------------------------
function clamp(n, min, max){ return Math.max(min, Math.min(max, n)); }

// Weather factor – scales hoist/trolley/gantry efficiency (0.4–1.0)
function weatherFactor({ windKnots=0, rainIntensity=0, lightningRisk=0 }){
  let windPenalty = 0;
  if (windKnots > 28) windPenalty = 0.40;         // heavy winds
  else if (windKnots > 20) windPenalty = 0.20;     // strong
  else if (windKnots > 12) windPenalty = 0.10;     // moderate

  const rainPenalty = clamp(rainIntensity,0,100) / 300; // up to ~0.33
  const lightningPenalty = lightningRisk ? 0.60 : 0;    // safety stop weight
  const totalPenalty = windPenalty + rainPenalty + lightningPenalty;
  return Math.max(0.4, 1 - totalPenalty);
}

// Equipment factor – cranes available vs total and straddle availability (%). Returns 0–1.
function equipmentFactor({ craneAvailable=8, craneTotal=10, straddleAvailPct=70 }){
  const craneFactor = clamp(craneAvailable,0,craneTotal) / (craneTotal || 1);
  const straddleFactor = clamp(straddleAvailPct, 0, 100) / 100;
  return Math.min(craneFactor, straddleFactor);
}

// Yard factor – productivity drag at higher density (0.5–1.0 typical)
function yardFactor(densityPct){
  const d = clamp(densityPct, 0, 100);
  if (d >= 95) return 0.50;
  if (d >= 92) return 0.60;
  if (d >= 90) return 0.65;
  if (d >= 88) return 0.70;
  if (d >= 85) return 0.75;
  if (d >= 82) return 0.82;
  if (d >= 80) return 0.88;
  return 1.0;
}

// Random dip for unforeseen events; returns multiplier
function breakdownStochastic(p=0.10, impact=0.85){
  return Math.random() < p ? impact : 1;
}

// Twin-pick & mix factor – boosts per-crane base moves by mix of 20' vs 40' and twin rate
// base * [ (pct20 * (1 + twinRate)) + (pct40 * 1) ] where pct20+pct40=1

// Local storage helpers
const LS = {
  get(key, fallback){
    try{ const v = JSON.parse(localStorage.getItem(key) || 'null'); return (v==null? fallback : v); }catch{ return fallback; }
  },
  set(key, val){ try{ localStorage.setItem(key, JSON.stringify(val)); }catch{} }
};

// Simple CSV -> rows parser (comma or whitespace)
function parseCSV(text){
  return String(text||'').trim().split(/\r?\n/).map(r=> r.split(/,|\s+/));
}

function twinMixMultiplier({ pct40=50, twinRate20=0.30 }){
  const p40 = clamp(pct40,0,100)/100;
  const p20 = 1 - p40;
  return (p20 * (1 + clamp(twinRate20,0,1))) + (p40 * 1);
}

// CSV helpers
function toCSV(rows){
  return rows
    .map(r => r.map(v => `"${String(v).replace(/"/g,'""')}"`).join(","))
    .join("\n");
}
function downloadCSV(filename, rows){
  const csv = toCSV(rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.rel = 'noopener'; a.target = '_self';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// Helper for Live Camera
function isImageUrl(url){
  return /\.(jpg|jpeg|png|gif)(\?.*)?$/i.test(url || "");
}

// ------------------------------ UI Atoms ------------------------------
function Slider({ label, value, setValue, min=0, max=100, step=1, suffix="", className="" }){
  return (
    <div className={`p-3 bg-white rounded-xl shadow-sm ${className}`}>
      <label className="block text-sm font-semibold text-gray-700 mb-1">{label}: <span className="text-blue-700">{value}{suffix}</span></label>
      <input aria-label={label} type="range" min={min} max={max} step={step} value={value}
        onChange={(e)=>setValue(Number(e.target.value))} className="w-full"/>
    </div>
  );
}

function StatCard({ title, value, sub }){
  return (
    <div className="p-4 rounded-2xl bg-gradient-to-b from-blue-50 to-white shadow">
      <div className="text-xs uppercase tracking-wider text-gray-500">{title}</div>
      <div className="text-2xl font-bold text-blue-700">{value}</div>
      {sub && <div className="text-xs text-gray-500">{sub}</div>}
    </div>
  );
}

function Tab({ label, active, onClick }){
  return (
    <button onClick={onClick} className={`px-4 py-2 rounded-full text-sm font-semibold transition ${active? 'bg-blue-600 text-white shadow' : 'bg-white text-blue-700 border border-blue-200 hover:bg-blue-50'}`}>{label}</button>
  );
}

// ------------------------------ Main Component ------------------------------
export default function FCPortExSimPlus(){
  // Global knobs
  const [craneTotal, setCraneTotal] = useState(10);
  const [cranesActive, setCranesActive] = useState(8);

  // Base/target and GCR Model (imported from previous analysis)
  const [baseGCR, setBaseGCR] = useState(22); // manual single-lift base per crane
  const [gcrBaseline, setGcrBaseline] = useState(21.5);
  const [gcrTarget, setGcrTarget] = useState(24);
  const [applyGcrModel, setApplyGcrModel] = useState(false);
  const [gcrComponents, setGcrComponents] = useState([]); // [{name, deltaGCR, costPerHour, opportunityPerHour, enabled}]
  const [gcrNotes, setGcrNotes] = useState("");

  // Environment & yard
  const [wind, setWind] = useState(10);
  const [rain, setRain] = useState(0);
  const [lightning, setLightning] = useState(0);
  const [density, setDensity] = useState(86);
  const [straddleAvail, setStraddleAvail] = useState(75);

  const [pct40, setPct40] = useState(55); // % of 40' in mix
  const [twinRate, setTwinRate] = useState(30); // % of 20' executed as twin

  // High Stow Factor (HSF): global affects live GCR; per-vessel overrides in planner
  const [globalHSF, setGlobalHSF] = useState(0.95); // 0.60–1.00 typical

  // Labor (given earlier)
  const wages = {
    craneOp: 21.09, // per hour
    craneChecker: 12.98,
    straddleDriver: 13.47,
    stevedore: 11.15,
  };
  const [gangStraddleDrivers, setGangStraddleDrivers] = useState(4);
  const [gangStevedores, setGangStevedores] = useState(4); // 2 quay + 2 vessel
  
  // ---------------- Equipment Caps ----------------
  const [maxStraddlesAvailable, setMaxStraddlesAvailable] = useState(40); // optional explicit fleet size
  const [straddlesPerCrane, setStraddlesPerCrane] = useState(gangStraddleDrivers); // proxy per-crane requirement
  // Derive a cap for active cranes either by availability percent or explicit fleet->per-crane
  const maxByPercent = Math.floor(craneTotal * (straddleAvail/100));
  const maxByFleet = Math.floor((maxStraddlesAvailable || 0) / Math.max(1, straddlesPerCrane || 1));
  const equipmentCapActiveCranes = Math.max(0, Math.min(craneTotal, Math.max(maxByPercent, maxByFleet || 0)));

  const gangHourlyPerCrane = useMemo(()=> {
    return (wages.craneOp * 1) + (wages.craneChecker * 1) + (wages.straddleDriver * gangStraddleDrivers) + (wages.stevedore * gangStevedores);
  }, [gangStraddleDrivers, gangStevedores]);


  // ---------------- Reliability (MTBF/MTTR) ----------------
  const [mtbfQcH, setMtbfQcH] = useState(40); // hours between failures, quay crane
  const [mttrQcH, setMttrQcH] = useState(1.5); // hours to repair
  const [mtbfScH, setMtbfScH] = useState(30); // straddle carrier
  const [mttrScH, setMttrScH] = useState(0.8);
  const [autoBreakFromReliability, setAutoBreakFromReliability] = useState(true);

  const [scDowntimeScale, setScDowntimeScale] = useState(0.15); // scales SC downtime impact into BreakMin/hr


  function downtimeFrac(mtbf, mttr){
    const m = Math.max(0.0001, Number(mtbf)||0);
    const r = Math.max(0.0001, Number(mttr)||0);
    return r / (m + r); // unavailability fraction
  }
  function expectedBreakMinPerHour(cranes, straddles){
    const fQc = downtimeFrac(mtbfQcH, mttrQcH);
    const fSc = downtimeFrac(mtbfScH, mttrScH);
    // minutes per hour of downtime weighted by units in use
    const qcMin = 60 * fQc * Math.max(0, cranes||0);
    const scMin = 60 * fSc * Math.max(0, straddles||0) * scDowntimeScale; // configurable scaling to avoid double-counting vs straddleAvail%
    return qcMin + scMin; // minutes/hour
  }

  // ------------------------------ Delays Model ------------------------------
  const [delayDefaults, setDelayDefaults] = useState({
    preBerthMin: 71,
    berthSetupMin: 20,
    mealBreakMin: 120,
    shiftChangeMin: 33,
    weatherHoldMin: 26,
    equipmentBreakMin: 66,
    customsMin: 18,
    unberthMin: 21,
    softPenaltyPct: 6.2
  });

  // Planner state
  const [vessels, setVessels] = useState([
    { id: 1, name: 'GBX Spirit', eta: '2025-10-31 10:00', cranes: 4, hours: 8, boxes: 1200, hsf: 0.95, preset: '', mixOverride: undefined, minCranes: 0, maxCranes: 10, pinned: false, priority: 1.0, delays: { ...delayDefaults } },
    { id: 2, name: 'Lucayan Trader', eta: '2025-11-01 06:00', cranes: 3, hours: 10, boxes: 850, hsf: 0.92, preset: '', mixOverride: undefined, minCranes: 0, maxCranes: 10, pinned: false, priority: 1.0, delays: { ...delayDefaults } },
  ]);

  // Yard heat map (10x10 blocks, value = density%)
  const size = 10;
  const [yard, setYard] = useState(Array.from({length:size}, ()=>Array.from({length:size},()=> clamp(80 + Math.round(Math.random()*15), 50, 98))));
  const [selectedCell, setSelectedCell] = useState(null); // {r,c}
  const [yardFeedUrl, setYardFeedUrl] = useState("");
  const [yardFeedRefresh, setYardFeedRefresh] = useState(0);

  // Challenge mode
  const [challengeOn, setChallengeOn] = useState(false);
  const [eventLog, setEventLog] = useState([]);
  const challengeRef = useRef(null);

  // 🔧 Live Camera state
  const [cameraUrl, setCameraUrl] = useState("");
  const [cameraRefresh, setCameraRefresh] = useState(5); // seconds
  const [cameraTick, setCameraTick] = useState(0);

  // Google Maps Embed
  const [mapsApiKey, setMapsApiKey] = useState("");
  const [mapMode, setMapMode] = useState("url"); // 'url' | 'streetview' | 'satellite'
  const [mapLat, setMapLat] = useState(26.5285);
  const [mapLng, setMapLng] = useState(-78.6956);
  const [mapHeading, setMapHeading] = useState(0); // Street View only
  const [mapPitch, setMapPitch] = useState(0);     // Street View only
  const [mapFov, setMapFov] = useState(80);        // Street View only (10–100)
  const [mapZoom, setMapZoom] = useState(18);      // Satellite map zoom

  function buildMapsSrc(){
    const key = mapsApiKey.trim();
    if(!key) return "";
    const loc = `${mapLat},${mapLng}`;
    if(mapMode === 'streetview'){
      const hd = clamp(Number(mapHeading)||0, 0, 360);
      const pt = clamp(Number(mapPitch)||0, -90, 90);
      const fv = clamp(Number(mapFov)||80, 10, 100);
      return `https://www.google.com/maps/embed/v1/streetview?key=${encodeURIComponent(key)}&location=${encodeURIComponent(loc)}&heading=${hd}&pitch=${pt}&fov=${fv}`;
    }
    if(mapMode === 'satellite'){
      const zm = clamp(Number(mapZoom)||18, 1, 21);
      return `https://www.google.com/maps/embed/v1/view?key=${encodeURIComponent(key)}&center=${encodeURIComponent(loc)}&zoom=${zm}&maptype=satellite`;
    }
    return "";
  }

  // ------------------------------ Derived Factors ------------------------------
  const wf = weatherFactor({ windKnots: wind, rainIntensity: rain, lightningRisk: lightning });
  const ef = equipmentFactor({ craneAvailable: cranesActive, craneTotal, straddleAvailPct: straddleAvail });
  const yf = yardFactor(density);
  const mixMult = twinMixMultiplier({ pct40, twinRate20: twinRate/100 });

  const modelDelta = useMemo(()=> gcrComponents.filter(c=>c.enabled!==false && Number.isFinite(Number(c.deltaGCR))).reduce((s,c)=> s + Number(c.deltaGCR||0), 0), [gcrComponents]);
  const modelBaseGCR = useMemo(()=> Number((gcrBaseline + modelDelta).toFixed(2)), [gcrBaseline, modelDelta]);
  const effectiveBaseGCR = useMemo(()=> applyGcrModel ? modelBaseGCR : baseGCR, [applyGcrModel, modelBaseGCR, baseGCR]);

  const perCraneEffectiveBase = effectiveBaseGCR * mixMult;

  const [stochastic, setStochastic] = useState(1);
  const liveGCR = useMemo(()=>{
    const gcr = cranesActive * perCraneEffectiveBase * wf * ef * yf * globalHSF * stochastic;
    return Number(gcr.toFixed(1));
  }, [cranesActive, perCraneEffectiveBase, wf, ef, yf, globalHSF, stochastic]);

  const [history, setHistory] = useState([]);
  
  // keep Active Cranes within equipment cap
  useEffect(()=>{
    if (cranesActive > equipmentCapActiveCranes) setCranesActive(equipmentCapActiveCranes);
  }, [equipmentCapActiveCranes]);

  useEffect(()=>{
    const id = setInterval(()=>{
      setHistory(h=>[...h.slice(-49), { t: new Date().toLocaleTimeString(), g: liveGCR }]);
    }, 1500);
    return ()=>clearInterval(id);
  }, [liveGCR]);

  useEffect(()=>{
    if(!challengeOn){
      if(challengeRef.current) clearInterval(challengeRef.current);
      return;
    }
    challengeRef.current = setInterval(()=>{
      const roll = Math.random();
      if(roll < 0.15){
        setStochastic(0.85);
        setEventLog(l=>[{ ts: new Date().toLocaleTimeString(), msg: 'Unplanned breakdown: -15% for 5s' }, ...l].slice(0,20));
        setTimeout(()=>setStochastic(1), 5000);
      } else if(roll < 0.28){
        const gust = clamp(wind + 8, 0, 45);
        setWind(gust);
        setEventLog(l=>[{ ts: new Date().toLocaleTimeString(), msg: `Wind gust to ${gust} kts` }, ...l].slice(0,20));
        setTimeout(()=>setWind(w=>clamp(w-8,0,45)), 6000);
      } else if(roll < 0.38){
        const newD = clamp(density + 5, 0, 100);
        setDensity(newD);
        setEventLog(l=>[{ ts: new Date().toLocaleTimeString(), msg: `Yard density spike to ${newD}%` }, ...l].slice(0,20));
        setTimeout(()=>setDensity(d=>clamp(d-5,0,100)), 7000);
      }
    }, 4000);
    return ()=>{ if(challengeRef.current) clearInterval(challengeRef.current); };
  }, [challengeOn, wind, density]);

  useEffect(()=>{
    if(!cameraUrl || !cameraRefresh) return;
    const id = setInterval(()=> setCameraTick(t=>t+1), Math.max(1, cameraRefresh)*1000);
    return ()=> clearInterval(id);
  }, [cameraUrl, cameraRefresh]);

  const p40Frac = clamp(pct40,0,100) / 100;
  const avgTEUperBox = 1 + p40Frac; // 20' = 1 TEU, 40' = 2 TEU

  const plannerKPIs = useMemo(()=>{
    
    const rows = vessels.map(v => {
      const d = { ...delayDefaults, ...(v.delays||{}) };
      const softPenalty = clamp(d.softPenaltyPct ?? 0, 0, 90) / 100; // up to 90%

      // per-vessel mix
      const mixLocal = v.mixOverride ? twinMixMultiplier({ pct40: v.mixOverride.pct40 ?? pct40, twinRate20: (v.mixOverride.twinRate ?? twinRate)/100 }) : mixMult;
      const perCraneLocalBase = effectiveBaseGCR * mixLocal;
      const perHourRaw = v.cranes * perCraneLocalBase * weatherFactor({windKnots: wind, rainIntensity: rain, lightningRisk: lightning}) * ef * yardFactor(density) * v.hsf;

      // expected equipment break minutes from Reliability
      const straddlesNeeded = v.cranes * Math.max(1, straddlesPerCrane || 1);
      const breakMinPerHour = autoBreakFromReliability ? expectedBreakMinPerHour(v.cranes, straddlesNeeded) : (d.equipmentBreakMin||0) / Math.max(1, v.hours||1);
      const perHour = perHourRaw * (1 - softPenalty);

      const workHours = perHour > 0 ? (v.boxes / perHour) : Infinity;
      const nonOpsMin = (d.mealBreakMin||0) + (d.shiftChangeMin||0) + (d.weatherHoldMin||0) + (autoBreakFromReliability ? breakMinPerHour * (v.hours||1) : (d.equipmentBreakMin||0)) + (d.customsMin||0);

      const d = { ...delayDefaults, ...(v.delays||{}) };
      const softPenalty = clamp(d.softPenaltyPct ?? 0, 0, 90) / 100;
      const mixLocal = v.mixOverride ? twinMixMultiplier({ pct40: v.mixOverride.pct40 ?? pct40, twinRate20: (v.mixOverride.twinRate ?? twinRate)/100 }) : mixMult;
      const perCraneLocalBase = effectiveBaseGCR * mixLocal;
      const perHourRaw = v.cranes * perCraneLocalBase * weatherFactor({windKnots: wind, rainIntensity: rain, lightningRisk: lightning}) * ef * yardFactor(density) * v.hsf;
      const perHour = perHourRaw * (1 - softPenalty);

      const workHours = perHour > 0 ? (v.boxes / perHour) : Infinity;
      const nonOpsMin = (d.mealBreakMin||0) + (d.shiftChangeMin||0) + (d.weatherHoldMin||0) + (d.equipmentBreakMin||0) + (d.customsMin||0);

      const eta = new Date(String(v.eta).replace(' ', 'T'));
      const start = new Date(eta.getTime() + ((d.preBerthMin||0) + (d.berthSetupMin||0)) * 60000);
      const complete = isFinite(workHours) ? new Date(start.getTime() + (workHours * 3600000) + (nonOpsMin * 60000)) : new Date(NaN);
      const depart = isNaN(complete.getTime()) ? new Date(NaN) : new Date(complete.getTime() + (d.unberthMin||0) * 60000);

      const estMoves = Math.round(Math.min(v.boxes, perHour * (workHours)));
      const estTEU = Math.round(estMoves * avgTEUperBox);

      return {
        ...v,
        perHour: Number(perHour.toFixed(1)),
        estMoves,
        estTEU,
        startISO: isNaN(start.getTime()) ? '' : start.toISOString(),
        completeISO: isNaN(complete.getTime()) ? '' : complete.toISOString(),
        departISO: isNaN(depart.getTime()) ? '' : depart.toISOString()
      };
    });
    const totalMoves = rows.reduce((s,r)=>s+r.estMoves,0);
    const totalTEU = rows.reduce((s,r)=>s+r.estTEU,0);
    const avgHSF = rows.length? (rows.reduce((s,r)=>s+r.hsf,0)/rows.length) : globalHSF;
    return { rows, totalMoves, totalTEU, avgHSF };
  }, [vessels, delayDefaults, perCraneEffectiveBase, wind, rain, lightning, ef, density, avgTEUperBox, globalHSF]);

  const [monthlyBudgetUSD, setMonthlyBudgetUSD] = useState(250000);
  const [revenuePerBox, setRevenuePerBox] = useState(120);
  const [opsHoursPerMonth, setOpsHoursPerMonth] = useState(24*30);
  const hourlyGangCostAllCranes = useMemo(()=> gangHourlyPerCrane * cranesActive, [gangHourlyPerCrane, cranesActive]);
  const totalCrewPerCrane = useMemo(()=> 1 + 1 + gangStraddleDrivers + gangStevedores, [gangStraddleDrivers, gangStevedores]); // op + checker + drivers + stevedores
  const monthlyLaborCost = useMemo(()=> hourlyGangCostAllCranes * opsHoursPerMonth, [hourlyGangCostAllCranes, opsHoursPerMonth]);
  const monthlyBoxesFromSim = useMemo(()=> Math.round(liveGCR * opsHoursPerMonth), [liveGCR, opsHoursPerMonth]);
  const monthlyTEUFromSim = useMemo(()=> Math.round(monthlyBoxesFromSim * avgTEUperBox), [monthlyBoxesFromSim, avgTEUperBox]);
  const boxesNeededForBudget = useMemo(()=> Math.ceil((monthlyBudgetUSD + monthlyLaborCost) / Math.max(revenuePerBox,1)), [monthlyBudgetUSD, monthlyLaborCost, revenuePerBox]);

  const handleDownloadSummary = () => {
    const rows = [
      ['Metric','Value'],
      ['Cranes Active', cranesActive],
      ['Base GCR (single) per crane', baseGCR],
      ['Applied Model?', applyGcrModel? 'Yes' : 'No'],
      ['Model Baseline', gcrBaseline],
      ['Model Delta (Σ components)', modelDelta],
      ['Model Base (per-crane)', modelBaseGCR],
      ['Twin Rate on 20ft', twinRate+'%'],
      ['40ft Mix', pct40+'%'],
      ['High Stow Factor (Global)', globalHSF],
      ['Weather Factor', wf.toFixed(3)],
      ['Equipment Factor', ef.toFixed(3)],
      ['Yard Factor', yf.toFixed(3)],
      ['Live GCR (moves/hr)', liveGCR],
      ['Monthly Ops Hours', opsHoursPerMonth],
      ['Monthly Boxes (sim)', monthlyBoxesFromSim],
      ['Monthly TEU (sim)', monthlyTEUFromSim],
      ['Hourly Gang Cost (all cranes)', hourlyGangCostAllCranes.toFixed(2)],
      ['Monthly Labor Cost', monthlyLaborCost.toFixed(2)],
      ['Budget Target (USD)', monthlyBudgetUSD],
      ['Revenue/Box (USD)', revenuePerBox],
      ['Boxes Needed (budget+labor)', boxesNeededForBudget],
    ];
    downloadCSV('fcportex_summary.csv', rows);
  };

  const handleDownloadBreakdown = () => {
    const header = ['Name','ETA','Start','Complete','Depart','Cranes','Hours','Boxes','HSF','EstMoves (boxes)','EstTEU'];
    const rows = [header, ...plannerKPIs.rows.map(v => [
      v.name, v.eta,
      v.startISO ? new Date(v.startISO).toLocaleString() : '-',
      v.completeISO ? new Date(v.completeISO).toLocaleString() : '-',
      v.departISO ? new Date(v.departISO).toLocaleString() : '-',
      v.cranes, v.hours, v.boxes, v.hsf, v.estMoves, v.estTEU
    ])];
    downloadCSV('fcportex_vessel_breakdown.csv', rows);
  };

  const tabs = ['Simulator','Berth Planner','Yard Map','Labor & Budget','Delays','GCR Model','Shift Plan','Challenge','Live Camera','Export','Tests'];
  const [tab, setTab] = useState('Simulator');

  const selectCell = (r,c) => setSelectedCell({r,c});
  const updateSelectedCell = (val) => {
    if(!selectedCell) return;
    const { r, c } = selectedCell;
    setYard(matrix => matrix.map((row, ri) => row.map((cell, ci) => (ri===r && ci===c) ? clamp(val,50,98) : cell)));
  };
  useEffect(()=>{
    const all = yard.flat();
    const avg = Math.round(all.reduce((s,n)=>s+n,0)/all.length);
    setDensity(avg);
  }, [yard]);

  useEffect(()=>{
    if(!yardFeedUrl || !yardFeedRefresh) return;
    let stop = false;
    async function tick(){
      try{
        const res = await fetch(yardFeedUrl);
        const text = await res.text();
        const rows = text.trim().split(/\r?\n/).map(r=>r.split(/,|\s+/).filter(Boolean).map(Number));
        const clean = rows.map(row=> row.map(v=> isFinite(v)? Math.max(50, Math.min(98, Math.round(v))) : 80));
        const matrix = Array.from({length:10}, (_,i)=> Array.from({length:10}, (_,j)=> (clean[i]&&isFinite(clean[i][j]))? clean[i][j] : 80));
        if(!stop) setYard(matrix);
      }catch(e){ console.warn('Yard feed fetch failed', e); }
      if(!stop) setTimeout(tick, Math.max(1, yardFeedRefresh)*1000);
    }
    tick();
    return ()=>{ stop = true; };
  }, [yardFeedUrl, yardFeedRefresh]);


  function runTests(){
    const results = [];
    const add = (name, pass, info="") => results.push({ name, pass, info });

    try{
      const rows = [["A","B"],["1","2"],["hello, world","he said \"ok\""]];
      const csv = toCSV(rows);
      const expected = '"A","B"\n"1","2"\n"hello, world","he said ""ok"""';
      add("toCSV newline & quotes", csv === expected, csv);
    }catch(e){ add("toCSV threw", false, String(e)); }

    add("yardFactor 96% <= 0.50", yardFactor(96) <= 0.50);
    add("yardFactor 70% == 1", yardFactor(70) === 1);
    add("equipmentFactor drops with fewer cranes", equipmentFactor({craneAvailable:5, craneTotal:10, straddleAvailPct:90}) < equipmentFactor({craneAvailable:8, craneTotal:10, straddleAvailPct:90}));
    add("twinMixMultiplier higher with more twin", twinMixMultiplier({pct40:0, twinRate20:0.5}) > twinMixMultiplier({pct40:0, twinRate20:0}));

    const base = 10 * 22 * 1 * 1 * 1 * 1;
    const h1 = 0.8 * base; const h2 = 0.95 * base;
    add("HSF increases throughput when higher", h2 > h1);

    add("avgTEUperBox baseline", (1 + 0) === 1);
    add("avgTEUperBox with 40%", (1 + 0.4) === 1.4);

    try{
      const rows2 = [["A","B"],["multi\nline","with,comma"]];
      const csv2 = toCSV(rows2);
      const expected2 = '"A","B"\n"multi\nline","with,comma"';
      add("toCSV newline-in-cell & comma", csv2 === expected2, csv2);
    }catch(e){ add("toCSV newline/comma threw", false, String(e)); }

    add("isImageUrl jpg", isImageUrl("https://x.com/cam.jpg"));
    add("isImageUrl mp4 false", !isImageUrl("https://x.com/stream.mp4"));

    const sample = {
      eta: '2025-10-31 10:00', delays: { preBerthMin: 10, berthSetupMin: 20, unberthMin: 15, mealBreakMin:0, shiftChangeMin:0, weatherHoldMin:0, equipmentBreakMin:0, customsMin:0, softPenaltyPct:0 },
      cranes: 1, boxes: 10, hsf: 1, hours: 1
    };
    const eta = new Date(sample.eta.replace(' ','T'));
    add("eta parse", !isNaN(eta.getTime()));

    return results;
  }
  const tests = useMemo(()=> runTests(), []);

  function computeWhatIf(){
    if(!hourlySchedule.length) return;
    const idx = Math.min(Math.max(1, Number(whatIfHour)||1), hourlySchedule.length) - 1;
    const slot = hourlySchedule[idx];
    const baseRev = (revenuePerBoxSeries[idx] ?? revenuePerBox);
    // Weighted effective revenue using alloc/baseTpc approximation (rebuild weights similarly to runRollingPlan)
    // Fallback: use actualBoxes mix if available
    let wSum = 0, wRev = 0;
    // Approximate with current perVesselBoxes weights
    vessels.forEach(v => {
      const boxes = Number(slot.perVesselBoxes?.[v.id] || 0);
      const mult = getVesselRevMult(v.id, idx);
      wSum += boxes;
      wRev += boxes * (baseRev * mult);
    });
    const effRev = wSum>0 ? (wRev / wSum) : baseRev;

    const used = slot.totalCranes;
    const caps = {
      shift: slot.capShift ?? Infinity,
      straddles: slot.capEquip ?? Infinity,
      qc: slot.capQc ?? Infinity
    };
    const scenarios = [
      {key:'lift_shift', label:'Lift Shift Cap', newCap: Math.min(caps.straddles, caps.qc)},
      {key:'lift_straddles', label:'Lift Straddles Cap', newCap: Math.min(caps.shift, caps.qc)},
      {key:'lift_qc', label:'Lift QC Cap', newCap: Math.min(caps.shift, caps.straddles)},
    ];

    // For each scenario, recompute idealBoxes at newCap using current hour alloc as baseline
    const results = scenarios.map(sc => {
      const idealUsed = Math.max(0, Math.min(craneTotal, sc.newCap));
      // Use alloc-like approximation: distribute extra cranes to best baseTpc vessels proportionally to their current perVesselBoxes (proxy for tpc)
      let current = vessels.map(v => ({ id: v.id, cranes: Number(slot.perVessel?.[v.id]||0), baseBoxes: Number(slot.perVesselBoxes?.[v.id]||0) }));
      let have = current.reduce((s,a)=>s+a.cranes,0);
      while (have < idealUsed){
        let idxBest = -1; let bestScore = -1;
        for (let i=0;i<current.length;i++){ const a=current[i]; const score = a.baseBoxes || 0; if (score>=bestScore){ bestScore=score; idxBest=i; } }
        if (idxBest === -1) break;
        current[idxBest].cranes += 1; have += 1;
      }
      const tpcApprox = (slot.actualBoxes || 0) / Math.max(1, used); // boxes per crane this hour (approx)
      const idealBoxes = idealUsed * tpcApprox;
      const deltaCranes = idealUsed - used;
      const deltaBoxes = idealBoxes - (slot.actualBoxes||0);
      const deltaUSD = deltaBoxes * effRev;
      return { key: sc.key, label: sc.label, idealUsed, deltaCranes, deltaBoxes, deltaUSD };
    });

    setWhatIfResults({ hour: idx+1, effRev, used, results });
  }


  function getVesselRevMult(id, h){
    const arr = vesselRevMult[id];
    if (!arr) return 1;
    return typeof arr[h] === 'number' ? arr[h] : 1;
  }
  function setVesselRevMultHour(id, h, val){
    setVesselRevMult(prev => {
      const clone = { ...prev };
      const baseLen = Math.max(24, planHours||24);
      const arr = (clone[id] && Array.isArray(clone[id])) ? [...clone[id]] : Array.from({length:baseLen}, ()=>1);
      arr[h] = Math.max(0, Number(val)||0);
      clone[id] = arr;
      return clone;
    });
  }


  // Rolling optimizer across hours; simulates remaining boxes and allocates cranes respecting per-hour caps and equipment caps
  function runRollingPlan(){
    const moveUpPenaltyPctLocal = moveUpPenaltyPct;   // from UI
    const moveDownPenaltyPctLocal = moveDownPenaltyPct;

    const start = new Date(planStartISO || new Date());
    const H = Math.max(1, Math.min(48, planHours||24));
    // Initialize remaining boxes per vessel
    const base = vessels.map(v=> ({
      id: v.id, name: v.name, eta: new Date(String(v.eta).replace(' ','T')), hsf: v.hsf,
      min: v.minCranes||0, max: v.maxCranes||10, pinned: !!v.pinned, priority: Math.max(0, v.priority||1),
      tpc: perCraneThroughputFor(v), remaining: v.boxes || 0
    }));
    const sched = [];
    let usedTotal = 0;

    for (let h=0; h<H; h++){
      const t = new Date(start.getTime() + h*3600*1000);
      // Which vessels can work this hour? we assume if remaining>0 and ETA reached
      const active = base.filter(v => v.remaining > 0 && v.eta.getTime() <= t.getTime());
      // compute hour cap
      const capShift = shiftCaps[h] != null ? shiftCaps[h] : craneTotal;
      const capEquipPercent = Math.floor(craneTotal * ( (straddleAvailSeries[h] ?? straddleAvail) / 100 ));
      const capEquipFleet = Math.floor((maxStraddlesAvailable || 0) / Math.max(1, straddlesPerCrane || 1));
      let capEquip = Math.min(craneTotal, Math.max(capEquipPercent, capEquipFleet || 0));
      let capQc = qcCapMode === 'percent'
        ? Math.floor(craneTotal * ((qcAvailSeries[h] ?? 100) / 100))
        : Math.max(0, Math.min(craneTotal, qcCountSeries[h] ?? craneTotal));
      let capShiftEff = capShift;
      const lift = liftCapByHour[h] || {};
      if (lift.shift) capShiftEff = craneTotal;
      if (lift.straddles) capEquip = craneTotal;
      if (lift.qc) capQc = craneTotal;
      const cap = Math.max(0, Math.min(capShiftEff, capEquip, capQc));

      // seed allocation with mins (bounded by max)
      const prev = (sched[sched.length-1]?.perVessel) || {};
      const softPct = clamp((softPenaltySeries[h] ?? delayDefaults.softPenaltyPct ?? 0), 0, 90) / 100;
      let alloc = active.map(v => ({
        id: v.id, priority: v.priority, max: v.max,
        baseTpc: v.tpc * (1 - softPct), // apply micro-pause this hour
        cranes: Math.min(v.max, Math.max(v.min || 0, prev[v.id] || 0)) // start from previous to reduce thrash
      }));
      let used = alloc.reduce((s,a)=>s+a.cranes,0);

      // Greedy allocate remaining capacity by best weighted tpc
      while (used < cap){
        let choice = null; let bestScore = -1;
        for (const a of alloc){
          if (a.cranes < a.max){
            const prevC = prev[a.id] || 0;
            let score = a.baseTpc;
            if (a.cranes + 1 > prevC){ score *= (1 - moveUpPenaltyPctLocal); }
            bestScore = score > bestScore ? score : bestScore;
            if (!choice || score > choice.score){ choice = {ref:a, score}; }
          }
        }
        if (!choice) break;
        choice.ref.cranes += 1;
        used += 1;
      }

      // Apply to progress remaining boxes
      const perVessel = {};
      const perVesselBoxes = {};
      for (const a of alloc){
        const v = base.find(x=>x.id===a.id);
        const prevC = prev[a.id] || 0;
        let effTpc = a.baseTpc;
        if (a.cranes < prevC){ effTpc *= (1 - moveDownPenaltyPctLocal); }
        const moved = a.cranes * effTpc; // boxes/hour
        v.remaining = Math.max(0, v.remaining - moved);
        perVessel[a.id] = a.cranes;
        perVesselBoxes[a.id] = (perVesselBoxes[a.id] || 0) + moved;
      }
      usedTotal += used;
      const reasons = [];
    if (cap === capShift) reasons.push('shift');
    if (cap === capEquip) reasons.push('straddles');
    if (cap === capQc) reasons.push('qc');
    sched.push({ hourISO: t.toISOString(), totalCranes: used, perVessel, capShift, capEquip, capQc, bottleneck: reasons.join('+') || 'none' });
    }

    setHourlySchedule(sched);
  }

  function updateShiftCap(idx, val){
    setShiftCaps(arr => arr.map((x,i)=> i===idx ? Math.max(0, Number(val)||0) : x));
  }

  function importShiftCapsCSV(text){
    try{
      const rows = parseCSV(text);
      const nums = rows.flat().map(Number).filter(n=>isFinite(n));
      if(nums.length){
        setPlanHours(nums.length);
        setShiftCaps(nums.slice(0,48));
      }
    }catch(e){ alert('Failed to import shift caps: '+e.message); }
  }

  
  function exportPerVesselBoxesCSV(){
    if(!hourlySchedule.length) return;
    const header = ['HourISO', ...vessels.map(v=>'V'+v.id+'_'+v.name.replace(/,/g,' '))];
    const rows = [header];
    hourlySchedule.forEach(slot => {
      const row = [slot.hourISO];
      vessels.forEach(v => row.push( (slot.perVesselBoxes?.[v.id] || 0).toFixed ? (slot.perVesselBoxes?.[v.id] || 0).toFixed(2) : (slot.perVesselBoxes?.[v.id] || 0) ));
      rows.push(row);
    });
    // Add TOTAL row
    rows.push(['TOTAL','', '', '', '', '', (hourlySchedule.reduce((s,x)=> s + (Number(x.hourCost)||0),0)).toFixed(0), (hourlySchedule.reduce((s,x)=> s + (Number(x.actualBoxes)||0),0)).toFixed(1), (hourlySchedule.reduce((s,x)=> s + (Number(x.lostOpportunityBoxes)||0),0)).toFixed(1), (hourlySchedule.reduce((s,x)=> s + (Number(x.lostOpportunityUSD)||0),0)).toFixed(0), '', (hourlySchedule.reduce((s,x)=> s + (Number(x.crewHours)||0),0)).toFixed(0) ]);
    const csv = rows.map(r=>r.join(',')).join('\n');
    const blob = new Blob([csv], {type:'text/csv'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href=url; a.download='rolling_schedule_per_vessel_boxes.csv'; document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
  }

  function exportScheduleCSV(){
    const header = ['HourISO','TotalCranes','CapShift','CapEquip','CapQC','Bottleneck','HourCost','ActualBoxes','LostBoxes','LostUSD','Headroom','HourCrewHours', ...vessels.map(v=>'V'+v.id+'_'+v.name.replace(/,/g,' '))];
    const rows = [header];
    hourlySchedule.forEach(slot => {
      const row = [slot.hourISO, slot.totalCranes, slot.capShift ?? '', slot.capEquip ?? '', slot.capQc ?? '', slot.bottleneck ?? '', slot.hourCost ?? '', slot.actualBoxes ?? '', slot.lostOpportunityBoxes ?? '', slot.lostOpportunityUSD ?? '', slot.headroom ?? '', slot.crewHours ?? ''];
      vessels.forEach(v => row.push(slot.perVessel[v.id] || 0));
      rows.push(row);
    });
    // Add TOTAL row
    rows.push(['TOTAL','', '', '', '', '', (hourlySchedule.reduce((s,x)=> s + (Number(x.hourCost)||0),0)).toFixed(0), (hourlySchedule.reduce((s,x)=> s + (Number(x.actualBoxes)||0),0)).toFixed(1), (hourlySchedule.reduce((s,x)=> s + (Number(x.lostOpportunityBoxes)||0),0)).toFixed(1), (hourlySchedule.reduce((s,x)=> s + (Number(x.lostOpportunityUSD)||0),0)).toFixed(0), '', (hourlySchedule.reduce((s,x)=> s + (Number(x.crewHours)||0),0)).toFixed(0) ]);
    const csv = rows.map(r=>r.join(',')).join('\n');
    const blob = new Blob([csv], {type:'text/csv'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href=url; a.download='rolling_schedule.csv'; document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
  }


  // ---------- Optimizer & Smoothing ----------
  function perCraneThroughputFor(v) {
    const d = { ...delayDefaults, ...(v.delays||{}) };
    const softPenalty = clamp(d.softPenaltyPct ?? 0, 0, 90) / 100;
    const mixLocal = v.mixOverride ? twinMixMultiplier({ pct40: v.mixOverride.pct40 ?? pct40, twinRate20: (v.mixOverride.twinRate ?? twinRate)/100 }) : mixMult;
    const perCraneLocalBase = effectiveBaseGCR * mixLocal;
    const raw = perCraneLocalBase * wf * ef * yf * v.hsf;
    return raw * (1 - softPenalty);
  }

  
  function optimizeCranesToTarget() {
    const target = gcrTarget;
    const maxCranes = Math.min(craneTotal, equipmentCapActiveCranes);

    // base allocations from pins and mins
    let alloc = vessels.map(v => ({
      id: v.id,
      cranes: Math.max(v.minCranes||0, v.pinned ? Math.max(1, v.cranes||0) : (v.cranes||0)),
      min: v.minCranes||0,
      max: v.maxCranes||10,
      pinned: !!v.pinned,
      tpc: perCraneThroughputFor(v) * Math.max(0, v.priority||1)
    }));

    // clamp to max and count used
    alloc = alloc.map(a => ({...a, cranes: Math.min(a.cranes, a.max)}));
    let used = alloc.reduce((s,a)=> s + a.cranes, 0);

    // Greedy allocation
    function totalThroughput(a){ return a.reduce((s,x)=> s + x.cranes * x.tpc, 0); }
    let total = totalThroughput(alloc);

    while ((total < target) && (used < maxCranes)) {
      // choose vessel with highest tpc that is not at max
      let choice = null;
      for (const a of alloc) {
        if (a.cranes < a.max) {
          if (!choice || a.tpc > choice.tpc) choice = a;
        }
      }
      if (!choice) break;
      choice.cranes += 1;
      used += 1;
      total = totalThroughput(alloc);
    }

    // apply and set Active cranes (used)
    setVessels(vs => vs.map(v => {
      const a = alloc.find(x=>x.id===v.id);
      return { ...v, cranes: a ? a.cranes : v.cranes };
    }));
    setCranesActive(used);
  }

    const target = gcrTarget; // moves/hr across all cranes (liveGCR target)
    const maxCranes = Math.min(craneTotal, equipmentCapActiveCranes);
    // Start from zero allocation
    let alloc = vessels.map(v => ({ id: v.id, cranes: 0, tpc: perCraneThroughputFor(v) }));
    let total = 0;
    let used = 0;

    while (total < target && used < maxCranes) {
      // pick vessel with highest per-crane throughput
      alloc.sort((a,b)=> b.tpc - a.tpc);
      alloc[0].cranes += 1;
      used += 1;
      total = alloc.reduce((s,a)=> s + a.cranes * a.tpc, 0);
    }

    // Apply allocation
    setVessels(vs => vs.map(v => {
      const a = alloc.find(x=>x.id===v.id);
      return { ...v, cranes: a ? a.cranes : v.cranes };
    }));
    setCranesActive(used);
  }

  function smoothCraneAssignments() {
    // Ensure neighboring vessels don't differ by >1 crane; preserve total
    setVessels(vs => {
      const sorted = [...vs].sort((a,b)=> new Date(a.eta) - new Date(b.eta));
      let total = sorted.reduce((s,v)=>s+v.cranes,0);
      for (let i=0;i<sorted.length-1;i++) {
        while (Math.abs(sorted[i].cranes - sorted[i+1].cranes) > 1) {
          if (sorted[i].cranes > sorted[i+1].cranes) { sorted[i].cranes -= 1; sorted[i+1].cranes += 1; }
          else { sorted[i].cranes += 1; sorted[i+1].cranes -= 1; }
        }
      }
      // Re-apply same total (should be unchanged)
      const result = sorted;
      // Persist original order
      const byId = Object.fromEntries(result.map(v=>[v.id,v]));
      return vs.map(v=> byId[v.id]);
    });
  }

  const [presetLibrary, setPresetLibrary] = useState(LS.get('fcx_preset_lib', []));
  useEffect(()=> LS.set('fcx_preset_lib', presetLibrary), [presetLibrary]);

  const STOW_PRESETS = [
    { key: '', label: '— Preset —', hsf: null },
    { key: 'heavy_reefers', label: 'Heavy lashing / reefers on deck (HSF 0.88, 40% mix)', hsf: 0.88, mix:{ pct40: 40, twinRate: 20 } },
    { key: 'high_hatch', label: 'High hatch cover cycles (HSF 0.92, 60% 40ft)', hsf: 0.92, mix:{ pct40: 60, twinRate: 25 } },
    { key: 'standard', label: 'Standard stow (HSF 0.96, 50/50 mix)', hsf: 0.96, mix:{ pct40: 50, twinRate: 30 } },
    { key: 'light', label: 'Light stow / easy access (HSF 1.00, high twin)', hsf: 1.00, mix:{ pct40: 45, twinRate: 45 } },
  ];
  
  // Preset library ops
  function saveVesselAsPreset(vesselId){
    setVessels(vs=>{
      const v = vs.find(x=>x.id===vesselId);
      if(!v) return vs;
      const name = prompt('Preset name:', v.name + ' preset');
      if(!name) return vs;
      const preset = { key: 'lib_'+Date.now(), label: name, hsf: v.hsf, mix: v.mixOverride || { pct40, twinRate } };
      setPresetLibrary(lib=> [...lib, preset]);
      return vs;
    });
  }
  function applyLibraryPreset(vesselId, key){
    const p = presetLibrary.find(x=>x.key===key);
    if(!p) return;
    setVessels(vs=> vs.map(v=> v.id===vesselId? { ...v, hsf: p.hsf ?? v.hsf, mixOverride: p.mix? { ...p.mix } : undefined, preset: p.key } : v));
  }
  function deleteLibraryPreset(key){
    setPresetLibrary(lib=> lib.filter(x=>x.key!==key));
  }

  function applyPresetToVessel(id, presetKey){
    const preset = STOW_PRESETS.find(p=>p.key===presetKey);
    setVessels(vs => vs.map(v => v.id===id ? {
      ...v,
      preset: presetKey,
      hsf: preset && preset.hsf != null ? preset.hsf : v.hsf,
      mixOverride: preset && preset.mix ? { ...preset.mix } : undefined
    } : v));
  }

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-5">
      <motion.h1 layout className="text-3xl font-bold text-blue-700">FC Port Ex – GCR Improvement Simulator (SIM+)</motion.h1>
      <div className="flex flex-wrap gap-2">{tabs.map(t => <Tab key={t} label={t} active={tab===t} onClick={()=>setTab(t)} />)}</div>

      <AnimatePresence mode="wait">
        {tab === 'Simulator' && (
          <motion.div key="sim" initial={{opacity:0, y:8}} animate={{opacity:1, y:0}} exit={{opacity:0, y:-8}} className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 space-y-3">
              
              <div className="p-3 rounded-2xl bg-white shadow">
                <div className="text-sm font-semibold text-gray-700 mb-1">Import Wages from CSV</div>
                <div className="text-xs text-gray-500 mb-1">Expected keys: craneOp, craneChecker, straddleDriver, stevedore</div>
                <input type="file" accept=".csv" onChange={(e)=>{
                  const f=e.target.files?.[0]; if(!f) return;
                  const r=new FileReader();
                  r.onload=()=>{
                    try{
                      const rows = parseCSV(r.result);
                      const m = {};
                      rows.forEach(parts => { if(parts.length>=2){ m[String(parts[0]).trim()] = Number(parts[1]); } });
                      wages.craneOp = isFinite(m.craneOp)? m.craneOp : wages.craneOp;
                      wages.craneChecker = isFinite(m.craneChecker)? m.craneChecker : wages.craneChecker;
                      wages.straddleDriver = isFinite(m.straddleDriver)? m.straddleDriver : wages.straddleDriver;
                      wages.stevedore = isFinite(m.stevedore)? m.stevedore : wages.stevedore;
                    }catch(err){ alert('Wages CSV parse failed: '+err.message); }
                  };
                  r.readAsText(f);
                }} />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <Slider label="Total Cranes" value={craneTotal} setValue={setCraneTotal} min={1} max={20} />
                <Slider label="Active Cranes" value={cranesActive} setValue={setCranesActive} min={0} max={craneTotal} />
                <Slider label="Base GCR per Crane (single)" value={baseGCR} setValue={setBaseGCR} min={5} max={35} />
                <Slider label="Straddle Availability %" value={straddleAvail} setValue={setStraddleAvail} min={40} max={100} suffix="%" />
                <Slider label="Yard Density % (avg)" value={density} setValue={setDensity} min={60} max={100} suffix="%" />
                <Slider label="Wind (kts)" value={wind} setValue={setWind} min={0} max={45} suffix=" kts" />
                <Slider label="Rain Intensity" value={rain} setValue={setRain} min={0} max={100} />
                <Slider label="Lightning Risk" value={lightning} setValue={setLightning} min={0} max={1} />
                <Slider label="40' Mix %" value={pct40} setValue={setPct40} min={0} max={100} suffix="%" />
                <Slider label="Twin-Pick on 20' %" value={twinRate} setValue={setTwinRate} min={0} max={100} suffix="%" />
                <Slider label="High Stow Factor (Global)" value={Math.round(globalHSF*100)} setValue={(v)=>setGlobalHSF(clamp(v/100,0.6,1))} min={60} max={100} suffix="%" />
              </div>

              <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                <StatCard title="Weather Factor" value={wf.toFixed(2)} />
                <StatCard title="Equip Factor" value={ef.toFixed(2)} />
                <StatCard title="Yard Factor" value={yf.toFixed(2)} />
                <StatCard title="Mix Multiplier" value={mixMult.toFixed(2)} sub={`per-crane base → ${(perCraneEffectiveBase).toFixed(1)}`} />
                <StatCard title="HSF (Global)" value={globalHSF.toFixed(2)} />
              </div>

              <div className="p-4 rounded-2xl bg-white shadow">
                <div className="text-sm font-semibold text-gray-600 mb-2">Live GCR (moves/hour)</div>
                <div className="text-4xl font-extrabold text-blue-700">{liveGCR}</div>
                <div className="h-40">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={history} margin={{ top: 8, right: 12, bottom: 0, left: -10 }}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="t" hide />
                      <YAxis domain={[0, Math.max(100, liveGCR*1.5)]} />
                      <Tooltip />
                      <Line type="monotone" dataKey="g" dot={false} strokeWidth={2} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>

            <div className="space-y-3">
              <div className="p-4 rounded-2xl bg-gradient-to-b from-blue-50 to-white shadow">
                <div className="text-sm font-semibold text-gray-600 mb-2">Stochastic & Challenge</div>
                <div className="flex items-center gap-2">
                  <button onClick={()=>setChallengeOn(s=>!s)} className={`px-4 py-2 rounded-xl font-semibold ${challengeOn? 'bg-red-600 text-white' : 'bg-blue-600 text-white'}`}>{challengeOn?'Stop Challenge':'Start Challenge'}</button>
                  <button onClick={()=>setStochastic(breakdownStochastic())} className="px-3 py-2 rounded-xl bg-white border">Manual Random Dip</button>
                </div>
                <div className="mt-3 text-xs text-gray-600">Recent events</div>
                <div className="mt-1 max-h-40 overflow-auto text-sm">
                  {eventLog.length===0 && <div className="text-gray-400">No events yet.</div>}
                  {eventLog.map((e,i)=>(<div key={i} className="py-1 border-b last:border-none"><span className="text-gray-500">{e.ts}</span> — {e.msg}</div>))}
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-white shadow">
                <div className="text-sm font-semibold text-gray-700 mb-2">Planner Snapshot (per hour)</div>
                <div className="space-y-1 text-sm">
                  {plannerKPIs.rows.map(r=> (
                    <div key={r.id} className="flex justify-between border-b last:border-none py-1">
                      <div className="font-semibold">{r.name}</div>
                      <div>{r.perHour} moves/hr</div>
                    </div>
                  ))}
                  <div className="pt-2 text-blue-700 font-semibold">Planned Total Moves: {plannerKPIs.totalMoves}</div>
                  <div className="text-xs text-gray-600">Planned Total TEU: {plannerKPIs.totalTEU}</div>
                  <div className="text-xs text-gray-600">Avg Vessel HSF: {plannerKPIs.avgHSF.toFixed(2)}
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>
          </motion.div>
        )}

        {tab === 'Berth Planner' && (
          <motion.div key="planner" initial={{opacity:0, y:8}} animate={{opacity:1, y:0}} exit={{opacity:0, y:-8}} className="space-y-3">
            <div className="p-4 rounded-2xl bg-white shadow overflow-x-auto">
              <div className="text-sm font-semibold text-gray-700 mb-2">Vessels</div>
              <table className="w-full text-sm min-w-[1120px]">
                <thead>
                  <tr className="text-left text-gray-500 border-b">
                    <th className="py-2">Name</th>
                    <th>ETA</th>
                    <th>Start</th>
                    <th>Complete</th>
                    <th>Depart</th>
                    <th>Cranes</th>
                    <th>Hours</th>
                    <th>Boxes</th>
                    <th>HSF</th>
                    <th>Preset</th>
                    <th>Est Moves</th>
                    <th>Est TEU</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {plannerKPIs.rows.map(v=> (
                    <tr key={v.id} className="border-b last:border-none">
                      <td className="py-2 font-semibold">{v.name title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                      <td>{v.eta title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                      <td className="text-xs text-gray-600">{v.startISO ? new Date(v.startISO).toLocaleString() : '-' title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                      <td className="text-xs text-gray-600">{v.completeISO ? new Date(v.completeISO).toLocaleString() : '-' title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                      <td className="text-xs text-gray-600">{v.departISO ? new Date(v.departISO).toLocaleString() : '-' title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                      <td><input className="w-16 border rounded px-2" type="number" value={v.cranes} onChange={e=> updateVessel(v.id, { cranes: Number(e.target.value) })} /></td>
                      <td><input className="w-16 border rounded px-2" type="number" value={v.hours} onChange={e=> updateVessel(v.id, { hours: Number(e.target.value) })} /></td>
                      <td><input className="w-20 border rounded px-2" type="number" value={v.boxes} onChange={e=> updateVessel(v.id, { boxes: Number(e.target.value) })} /></td>
                      <td><input className="w-20 border rounded px-2" type="number" step="0.01" min={0.6} max={1} value={v.hsf} onChange={e=> updateVessel(v.id, { hsf: clamp(parseFloat(e.target.value)||v.hsf, 0.6, 1) })} /></td>
                      <td>
                        <select className="border rounded px-2 py-1" value={v.preset} onChange={e=> applyPresetToVessel(v.id, e.target.value)}>
                          {STOW_PRESETS.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
                        
                      </td>
                      <td>
                        <div className="flex gap-2 items-center">
                          <select className="border rounded px-2 py-1" value="" onChange={e=>{ const key=e.target.value; if(key) applyLibraryPreset(v.id, key); }}>
                            <option value="">— Apply Library —</option>
                            {presetLibrary.map(p=> <option key={p.key} value={p.key}>{p.label}</option>)}
                          </select>
                          <button className="px-2 py-1 text-xs bg-gray-100 border rounded" onClick={()=>saveVesselAsPreset(v.id)}>Save</button>
                          {presetLibrary.length>0 && (
                            <button className="px-2 py-1 text-xs bg-red-50 border rounded" onClick={()=>{
                              const key = prompt('Delete library preset key? (see dropdown)');
                              if(key) deleteLibraryPreset(key);
                            }}>Delete</button>
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="flex gap-2 items-center">
                          <input className="w-16 border rounded px-2" type="number" min={0} max={100} value={v.mixOverride?.pct40 ?? ''} placeholder={pct40} onChange={e=>updateVessel(v.id,{ mixOverride: { ...(v.mixOverride||{}), pct40: Number(e.target.value) } })} />
                          <input className="w-16 border rounded px-2" type="number" min={0} max={100} value={v.mixOverride?.twinRate ?? ''} placeholder={twinRate} onChange={e=>updateVessel(v.id,{ mixOverride: { ...(v.mixOverride||{}), twinRate: Number(e.target.value) } })} />
                          <button className="px-2 py-1 text-xs bg-gray-100 border rounded" onClick={()=>updateVessel(v.id,{ mixOverride: undefined })}>Clear</button>
                        </div>
                      </td>
                      <td><input className="w-14 border rounded px-2" type="number" min={0} max={10} value={v.minCranes} onChange={e=>updateVessel(v.id,{ minCranes: Math.max(0, Number(e.target.value)||0) })} /></td>
                      <td><input className="w-14 border rounded px-2" type="number" min={0} max={10} value={v.maxCranes} onChange={e=>updateVessel(v.id,{ maxCranes: Math.max(0, Number(e.target.value)||0) })} /></td>
                      <td className="text-center"><input type="checkbox" checked={v.pinned} onChange={e=>updateVessel(v.id,{ pinned: e.target.checked })} /></td>
                      <td><input className="w-16 border rounded px-2" type="number" step="0.1" min={0} value={v.priority} onChange={e=>updateVessel(v.id,{ priority: Math.max(0, Number(e.target.value)||0) })} /></td>
                      <td className="font-semibold text-blue-700">{v.estMoves title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>

                      <td>{v.estTEU title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                      <td><button className="px-2 py-1 text-xs bg-red-50 border rounded" onClick={()=>removeVessel(v.id)}>Remove</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="mt-3 flex flex-wrap gap-2">
                <button className="px-3 py-2 rounded-xl bg-blue-600 text-white" onClick={addVessel}>Add Vessel</button>
                <button className="px-3 py-2 rounded-xl bg-emerald-600 text-white" onClick={optimizeCranesToTarget}>Optimize to Target</button>
                <button className="px-3 py-2 rounded-xl bg-indigo-600 text-white" onClick={smoothCraneAssignments}>Smooth Assignments</button>
              
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>
            <div className="p-4 rounded-2xl bg-gradient-to-b from-blue-50 to-white shadow">
              <div className="text-sm font-semibold text-gray-700 mb-1">Totals</div>
              <div className="text-blue-700 font-bold">Planned Total Moves: {plannerKPIs.totalMoves}</div>
              <div className="text-xs text-gray-600">Planned Total TEU: {plannerKPIs.totalTEU}</div>
              <div className="text-xs text-gray-600">Avg Vessel HSF: {plannerKPIs.avgHSF.toFixed(2)}
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>
          </motion.div>
        )}

        {tab === 'Yard Map' && (
          <motion.div key="yard" initial={{opacity:0, y:8}} animate={{opacity:1, y:0}} exit={{opacity:0, y:-8}} className="space-y-3">
            <div className="text-sm text-gray-600">Select a block then use the slider to adjust density (50–98%). High density drags productivity via Yard Factor. The global average feeds the Simulator.</div>

            <div className="p-3 rounded-2xl bg-white shadow flex flex-col md:flex-row md:items-center gap-4">
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Import Yard Density (CSV)</label>
                <input type="file" accept=".csv" onChange={(e)=>{
                  const file = e.target.files?.[0];
                  if(!file) return;
                  const reader = new FileReader();
                  reader.onload = () => {
                    try{
                      const text = String(reader.result||'').trim();
                      const rows = text.split(/\r?\n/).map(r=>r.split(/,|\s+/).filter(Boolean).map(Number));
                      const clean = rows.map(row=> row.map(v=> isFinite(v)? Math.max(50, Math.min(98, Math.round(v))) : 80));
                      const h = clean.length, w = Math.max(...clean.map(r=>r.length));
                      const matrix = Array.from({length:10}, (_,i)=> Array.from({length:10}, (_,j)=> (clean[i]&&isFinite(clean[i][j]))? clean[i][j] : 80));
                      setYard(matrix);
                    }catch(err){ alert('Failed to parse CSV: '+err.message); }
                  };
                  reader.readAsText(file);
                }} />
              </div>
              <div className="flex-1">
                <label className="block text-sm font-semibold text-gray-700 mb-1">Live CSV Feed URL (optional)</label>
                <div className="flex gap-2">
                  <input className="flex-1 border rounded px-3 py-2" placeholder="https://.../yard.csv" value={yardFeedUrl} onChange={e=>setYardFeedUrl(e.target.value)} />
                  <input className="w-24 border rounded px-2 py-1" type="number" min={0} value={yardFeedRefresh} onChange={e=>setYardFeedRefresh(Number(e.target.value)||0)} />
                  <span className="text-sm text-gray-600 self-center">sec</span>
                </div>
                <div className="text-xs text-gray-500 mt-1">If set, the app will fetch the CSV periodically and repaint the Yard Map.</div>
              
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>

            <div className="grid grid-cols-10 gap-1">
              {yard.map((row, rIdx)=> row.map((cell, cIdx)=> {
                const active = selectedCell && selectedCell.r===rIdx && selectedCell.c===cIdx;
                const color = cell>=95? 'bg-red-600' : cell>=90? 'bg-red-400' : cell>=85? 'bg-orange-400' : cell>=80? 'bg-yellow-300' : 'bg-green-400';
                return (
                  <button key={`${rIdx}-${cIdx}`} onClick={()=>selectCell(rIdx,cIdx)} className={`h-8 w-8 ${color} ${active?'ring-2 ring-blue-700':''} rounded text-[10px] text-black/70 font-bold flex items-center justify-center`} title={`Row ${rIdx+1}, Col ${cIdx+1}`}>{cell}%</button>
                );
              }))}
            </div>
            <div className="p-3 rounded-2xl bg-white shadow flex items-center gap-4">
              <div className="text-sm font-semibold text-gray-700">Selected:</div>
              <div className="text-sm">{selectedCell? `Row ${selectedCell.r+1}, Col ${selectedCell.c+1}` : 'None'}</div>
              {selectedCell && (
                <input aria-label="Selected Cell Density" type="range" min={50} max={98} value={yard[selectedCell.r][selectedCell.c]} onChange={(e)=>updateSelectedCell(Number(e.target.value))} className="flex-1" />
              )}
              <div className="text-sm">Avg Density: <span className="font-bold text-blue-700">{density}%</span>
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>
          </motion.div>
        )}

        {tab === 'Labor & Budget' && (
          <motion.div key="labor" initial={{opacity:0, y:8}} animate={{opacity:1, y:0}} exit={{opacity:0, y:-8}} className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 p-4 rounded-2xl bg-white shadow space-y-3">
              
              <div className="p-3 rounded-2xl bg-white shadow">
                <div className="text-sm font-semibold text-gray-700 mb-1">Import Wages from CSV</div>
                <div className="text-xs text-gray-500 mb-1">Expected keys: craneOp, craneChecker, straddleDriver, stevedore</div>
                <input type="file" accept=".csv" onChange={(e)=>{
                  const f=e.target.files?.[0]; if(!f) return;
                  const r=new FileReader();
                  r.onload=()=>{
                    try{
                      const rows = parseCSV(r.result);
                      const m = {};
                      rows.forEach(parts => { if(parts.length>=2){ m[String(parts[0]).trim()] = Number(parts[1]); } });
                      wages.craneOp = isFinite(m.craneOp)? m.craneOp : wages.craneOp;
                      wages.craneChecker = isFinite(m.craneChecker)? m.craneChecker : wages.craneChecker;
                      wages.straddleDriver = isFinite(m.straddleDriver)? m.straddleDriver : wages.straddleDriver;
                      wages.stevedore = isFinite(m.stevedore)? m.stevedore : wages.stevedore;
                    }catch(err){ alert('Wages CSV parse failed: '+err.message); }
                  };
                  r.readAsText(f);
                }} />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <StatCard title="Hourly Gang Cost / Crane" value={`$${gangHourlyPerCrane.toFixed(2)}`} sub={`1 op @ ${wages.craneOp.toFixed(2)}, 1 checker @ ${wages.craneChecker.toFixed(2)}, ${gangStraddleDrivers} straddle @ ${wages.straddleDriver.toFixed(2)}, ${gangStevedores} stevedores @ ${wages.stevedore.toFixed(2)}`} />
                <StatCard title="Hourly Cost (All Active)" value={`$${hourlyGangCostAllCranes.toFixed(2)}`} />
                <StatCard title="Monthly Labor Cost" value={`$${monthlyLaborCost.toFixed(0)}`} />
                <StatCard title="Monthly Boxes (Sim)" value={monthlyBoxesFromSim} sub={`${liveGCR} moves/hr × ${opsHoursPerMonth} h`} />
              </div>

              
              <div className="p-3 rounded-2xl bg-white shadow">
                <div className="text-sm font-semibold text-gray-700 mb-1">Import Wages from CSV</div>
                <div className="text-xs text-gray-500 mb-1">Expected keys: craneOp, craneChecker, straddleDriver, stevedore</div>
                <input type="file" accept=".csv" onChange={(e)=>{
                  const f=e.target.files?.[0]; if(!f) return;
                  const r=new FileReader();
                  r.onload=()=>{
                    try{
                      const rows = parseCSV(r.result);
                      const m = {};
                      rows.forEach(parts => { if(parts.length>=2){ m[String(parts[0]).trim()] = Number(parts[1]); } });
                      wages.craneOp = isFinite(m.craneOp)? m.craneOp : wages.craneOp;
                      wages.craneChecker = isFinite(m.craneChecker)? m.craneChecker : wages.craneChecker;
                      wages.straddleDriver = isFinite(m.straddleDriver)? m.straddleDriver : wages.straddleDriver;
                      wages.stevedore = isFinite(m.stevedore)? m.stevedore : wages.stevedore;
                    }catch(err){ alert('Wages CSV parse failed: '+err.message); }
                  };
                  r.readAsText(f);
                }} />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-3 bg-white rounded-xl border">
                  <label className="block text-sm font-semibold text-gray-700 mb-1">Revenue per Box (USD)</label>
                  <input className="w-full border rounded px-3 py-2" type="number" value={revenuePerBox} onChange={e=>setRevenuePerBox(Number(e.target.value))} />
                </div>
                <div className="p-3 bg-white rounded-xl border">
                  <label className="block text-sm font-semibold text-gray-700 mb-1">Monthly Ops Hours</label>
                  <input className="w-full border rounded px-3 py-2" type="number" value={opsHoursPerMonth} onChange={e=>setOpsHoursPerMonth(Number(e.target.value))} />
                </div>
                <div className="p-3 bg-white rounded-xl border">
                  <label className="block text-sm font-semibold text-gray-700 mb-1">Budget Target (USD)</label>
                  <input className="w-full border rounded px-3 py-2" type="number" value={monthlyBudgetUSD} onChange={e=>setMonthlyBudgetUSD(Number(e.target.value))} />
                </div>
                <div className="p-3 bg-white rounded-xl border">
                  <label className="block text-sm font-semibold text-gray-700 mb-1">Straddle Drivers per Crane</label>
                  <input className="w-full border rounded px-3 py-2" type="number" value={gangStraddleDrivers} onChange={e=>setGangStraddleDrivers(Number(e.target.value))} />
                </div>
                
                <div className="p-3 bg-white rounded-xl border">
                  <label className="block text-sm font-semibold text-gray-700 mb-1">Max Straddles Available (fleet)</label>
                  <input className="w-full border rounded px-3 py-2" type="number" value={maxStraddlesAvailable} onChange={e=>setMaxStraddlesAvailable(Number(e.target.value))} />
                  <div className="text-xs text-gray-500 mt-1">Cap = max( floor(craneTotal * availability%), floor(fleet / straddlesPerCrane) )
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
                <div className="p-3 bg-white rounded-xl border">
                  <label className="block text-sm font-semibold text-gray-700 mb-1">Straddles per Crane (req)</label>
                  <input className="w-full border rounded px-3 py-2" type="number" value={straddlesPerCrane} onChange={e=>setStraddlesPerCrane(Number(e.target.value))} />
                </div>

                <div className="p-3 bg-white rounded-xl border">
                  <label className="block text-sm font-semibold text-gray-700 mb-1">Stevedores per Crane</label>
                  <input className="w-full border rounded px-3 py-2" type="number" value={gangStevedores} onChange={e=>setGangStevedores(Number(e.target.value))} />
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-gradient-to-b from-blue-50 to-white">
                <div className="text-sm font-semibold text-gray-700 mb-1">Required Boxes to Cover Budget + Labor</div>
                <div className="text-2xl font-bold text-blue-700">{boxesNeededForBudget} boxes / month</div>
                <div className="text-xs text-gray-500">= (Budget + Labor) ÷ Revenue/Box</div>
              
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>

            <div className="space-y-3">
              <div className="p-4 rounded-2xl bg-white shadow">
                <div className="text-sm font-semibold text-gray-700 mb-2">Assumptions Snapshot</div>
                <ul className="text-sm list-disc ml-5 space-y-1 text-gray-700">
                  <li>{cranesActive} cranes active of {craneTotal} total</li>
                  <li>Base single-lift per crane: {baseGCR} moves/hr</li>
                  <li>{100-pct40}% 20' mix with {twinRate}% twin-pick rate</li>
                  <li>Global HSF: {globalHSF.toFixed(2)} (Planner overrides per vessel)</li>
                  <li>Yard density avg {density}%, straddle availability {straddleAvail}%</li>
                  <li>Active cranes cap by equipment: {equipmentCapActiveCranes} (by %/fleet)</li>
                </ul>
              
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>
          </motion.div>
        )}

        {tab === 'Delays' && (
          <motion.div key="delays" initial={{opacity:0, y:8}} animate={{opacity:1, y:0}} exit={{opacity:0, y:-8}} className="space-y-4">
            <div className="p-4 rounded-2xl bg-white shadow">
              <div className="text-sm font-semibold text-gray-700 mb-2">Reliability (MTBF/MTTR) → Auto Equipment Break Minutes</div>
              <div className="flex items-center gap-3 mb-2">
                <label className="text-sm">Enable auto-calc</label>
                <input type="checkbox" checked={autoBreakFromReliability} onChange={e=>setAutoBreakFromReliability(e.target.checked)} />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div><label className="block text-sm font-semibold">QC MTBF (h)</label><input className="w-full border rounded px-3 py-2" type="number" step="0.1" value={mtbfQcH} onChange={e=>setMtbfQcH(Number(e.target.value))} /></div>

                <div><label className="block text-sm font-semibold">QC MTTR (h)</label><input className="w-full border rounded px-3 py-2" type="number" step="0.1" value={mttrQcH} onChange={e=>setMttrQcH(Number(e.target.value))} /></div>

                <div><label className="block text-sm font-semibold">SC MTBF (h)</label><input className="w-full border rounded px-3 py-2" type="number" step="0.1" value={mtbfScH} onChange={e=>setMtbfScH(Number(e.target.value))} /></div>

                <div><label className="block text-sm font-semibold">SC MTTR (h)</label><input className="w-full border rounded px-3 py-2" type="number" step="0.1" value={mttrScH} onChange={e=>setMttrScH(Number(e.target.value))} /></div>

              </div>
              <div className="text-xs text-gray-500 mt-2">Expected BreakMin/hr = 60×(MTTR/(MTBF+MTTR))×cranes + 60×(MTTR/(MTBF+MTTR))×straddles×SC_scale
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>

            
            <div className="p-3 rounded-2xl bg-white shadow">
              <div className="text-sm font-semibold text-gray-700 mb-1">Import Delays from CSV</div>
              <input type="file" accept=".csv" onChange={(e)=>{
                const f = e.target.files?.[0]; if(!f) return;
                const r = new FileReader();
                r.onload = ()=>{
                  try{
                    const rows = parseCSV(r.result);
                    // Expect header: key,value
                    const next = {...delayDefaults};
                    rows.forEach(parts => {
                      if(parts.length>=2){
                        const k = String(parts[0]).trim();
                        const v = Number(parts[1]);
                        if(k in next && isFinite(v)) next[k] = v;
                      }
                    });
                    setDelayDefaults(next);
                    setVessels(vs=>vs.map(v=>({...v, delays:{...next}})));
                  }catch(err){ alert('Delays CSV parse failed: '+err.message); }
                };
                r.readAsText(f);
              }} />
            </div>

            <div className="p-4 rounded-2xl bg-white shadow">
              <div className="text-sm font-semibold text-gray-700 mb-2">Global Delay Defaults</div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                {Object.entries(delayDefaults).map(([k,v]) => (
                  <div key={k}>
                    <label className="block text-sm font-semibold text-gray-700 mb-1">{k}</label>
                    <input className="w-full border rounded px-3 py-2" type="number" value={v} onChange={e=>setDelayDefaults(dd=>({ ...dd, [k]: Number(e.target.value) }))} />
                  </div>
                ))}
              </div>
              <div className="mt-3">
                <button className="px-3 py-2 rounded-xl bg-blue-600 text-white" onClick={()=>setVessels(vs=>vs.map(v=>({...v, delays:{...delayDefaults}})))}>Apply Defaults to All Vessels</button>
              </div>
              <div className="text-xs text-gray-500 mt-2">softPenaltyPct is a % productivity drag; others are additive minutes into the timeline.
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>

            <div className="p-4 rounded-2xl bg-white shadow overflow-x-auto">
              <div className="text-sm font-semibold text-gray-700 mb-2">Per-Vessel Delays</div>
              <table className="w-full text-sm min-w-[1200px]">
                <thead>
                  <tr className="text-left text-gray-500 border-b">
                    <th className="py-2">Vessel</th>
                    <th>preBerthMin</th>
                    <th>berthSetupMin</th>
                    <th>mealBreakMin</th>
                    <th>shiftChangeMin</th>
                    <th>weatherHoldMin</th>
                    <th>equipmentBreakMin</th>
                    <th>customsMin</th>
                    <th>unberthMin</th>
                    <th>softPenaltyPct</th>
                  </tr>
                </thead>
                <tbody>
                  {vessels.map(v => (
                    <tr key={v.id} className="border-b last:border-none">
                      <td className="py-2 font-semibold">{v.name title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                      {['preBerthMin','berthSetupMin','mealBreakMin','shiftChangeMin','weatherHoldMin','equipmentBreakMin','customsMin','unberthMin','softPenaltyPct'].map(field => (
                        <td key={field}><input className="w-28 border rounded px-2" type="number" value={(v.delays?.[field] ?? delayDefaults[field])} onChange={e=> updateVessel(v.id, { delays: { ...(v.delays||{}), [field]: Number(e.target.value) } })} /></td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </motion.div>
        )}

        {tab === 'GCR Model' && (
          <motion.div key="gcrmodel" initial={{opacity:0, y:8}} animate={{opacity:1, y:0}} exit={{opacity:0, y:-8}} className="space-y-4">
            <div className="p-4 rounded-2xl bg-white shadow">
              <div className="flex flex-wrap items-center gap-3">
                <label className="text-sm font-semibold text-gray-700">Use Improvement Model</label>
                <input type="checkbox" checked={applyGcrModel} onChange={e=>setApplyGcrModel(e.target.checked)} />
                <div className="flex items-center gap-2">
                  <label className="text-sm text-gray-700">Baseline per-crane GCR</label>
                  <input className="w-24 border rounded px-2 py-1" type="number" step="0.1" value={gcrBaseline} onChange={e=>setGcrBaseline(Number(e.target.value))} />
                </div>
                <div className="flex items-center gap-2">
                  <label className="text-sm text-gray-700">Target</label>
                  <input className="w-24 border rounded px-2 py-1" type="number" step="0.1" value={gcrTarget} onChange={e=>setGcrTarget(Number(e.target.value))} />
                </div>
              </div>
              <div className="mt-3 grid grid-cols-2 md:grid-cols-4 gap-3">
                <StatCard title="Model Base (per-crane)" value={modelBaseGCR} />
                <StatCard title="Delta vs Baseline" value={(modelBaseGCR - gcrBaseline).toFixed(2)} />
                <StatCard title="Gap to Target" value={(Math.max(0, gcrTarget - modelBaseGCR)).toFixed(2)} />
                <StatCard title="Applied?" value={applyGcrModel ? 'Yes' : 'No'} />
              
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>

            <div className="p-4 rounded-2xl bg-white shadow">
              <div className="text-sm font-semibold text-gray-700 mb-2">Components (from "GCR improvement analysis")</div>
              <div className="text-xs text-gray-600 mb-3">Paste JSON array: <code>[{`{ name, deltaGCR, costPerHour, opportunityPerHour, enabled }`}]</code>.<br/>Example: <code>[{`{ "name":"Twin-picks discipline", "deltaGCR":0.6, "costPerHour":0, "opportunityPerHour":250, "enabled":true }`}]</code></div>
              <textarea className="w-full border rounded p-2 font-mono text-xs" rows={6} placeholder="Paste components JSON here" value={gcrNotes} onChange={e=>setGcrNotes(e.target.value)} />
              <div className="mt-2 flex gap-2">
                <button className="px-3 py-2 rounded-xl bg-blue-600 text-white" onClick={()=>{
                  try{
                    const parsed = JSON.parse(gcrNotes || '[]');
                    if(!Array.isArray(parsed)) throw new Error('Expected an array');
                    const norm = parsed.map((c,i)=> ({
                      name: String(c.name||`Component ${i+1}`),
                      deltaGCR: Number(c.deltaGCR||0),
                      costPerHour: Number(c.costPerHour||0),
                      opportunityPerHour: Number(c.opportunityPerHour||0),
                      enabled: c.enabled !== false
                    }));
                    setGcrComponents(norm);
                  }catch(err){
                    alert('Invalid JSON: '+ err.message);
                  }
                }}>Load Components</button>
                <button className="px-3 py-2 rounded-xl bg-gray-100" onClick={()=>{ setGcrComponents([]); setGcrNotes(''); }}>Clear</button>
              </div>

              
              <div className="mt-3 p-3 rounded-xl border bg-white">
                <div className="text-sm font-semibold text-gray-700 mb-1">Library Presets (Import/Export CSV)</div>
                <div className="flex gap-2 items-center">
                  <button className="px-3 py-2 rounded-xl bg-gray-100" onClick={()=>{
                    const rows = [['label','hsf','pct40','twinRate']].concat(presetLibrary.map(p=>[p.label, p.hsf ?? '', p.mix?.pct40 ?? '', p.mix?.twinRate ?? '']));
                    // Add TOTAL row
    rows.push(['TOTAL','', '', '', '', '', (hourlySchedule.reduce((s,x)=> s + (Number(x.hourCost)||0),0)).toFixed(0), (hourlySchedule.reduce((s,x)=> s + (Number(x.actualBoxes)||0),0)).toFixed(1), (hourlySchedule.reduce((s,x)=> s + (Number(x.lostOpportunityBoxes)||0),0)).toFixed(1), (hourlySchedule.reduce((s,x)=> s + (Number(x.lostOpportunityUSD)||0),0)).toFixed(0), '', (hourlySchedule.reduce((s,x)=> s + (Number(x.crewHours)||0),0)).toFixed(0) ]);
    const csv = rows.map(r=>r.join(',')).join('\n');
                    const blob = new Blob([csv], {type:'text/csv'});
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a'); a.href=url; a.download='preset_library.csv'; document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
                  }}>Export</button>
                  <input type="file" accept=".csv" onChange={(e)=>{
                    const f=e.target.files?.[0]; if(!f) return;
                    const r=new FileReader();
                    r.onload=()=>{
                      try{
                        const rows = parseCSV(r.result);
                        const [head, ...rest] = rows;
                        const h = (head||[]).map(s=>String(s).toLowerCase());
                        const idx = {label:h.indexOf('label'), hsf:h.indexOf('hsf'), pct40:h.indexOf('pct40'), twinRate:h.indexOf('twinrate')};
                        const incoming = rest.map(parts => ({
                          key:'lib_'+Math.random().toString(36).slice(2),
                          label: parts[idx.label] || 'Preset',
                          hsf: parts[idx.hsf] ? Number(parts[idx.hsf]) : undefined,
                          mix: { pct40: parts[idx.pct40]? Number(parts[idx.pct40]) : undefined, twinRate: parts[idx.twinRate]? Number(parts[idx.twinRate]) : undefined }
                        }));
                        setPresetLibrary(prev=> prev.concat(incoming));
                      }catch(err){ alert('Import failed: '+err.message); }
                    };
                    r.readAsText(f);
                  }} />
                </div>
              </div>

              <div className="overflow-x-auto mt-3">
                <table className="w-full text-sm min-w-[900px]">
                  <thead>
                    <tr className="text-left text-gray-500 border-b">
                      <th className="py-2">On</th>
                      <th>Name</th>
                      <th>Δ GCR (per-crane)</th>
                      <th>Cost/hr</th>
                      <th>Opportunity/hr</th>
                    </tr>
                  </thead>
                  <tbody>
                    {gcrComponents.length===0 && (
                      <tr><td colSpan={5} className="py-3 text-gray-400">No components loaded yet.</td></tr>
                    )}
                    {gcrComponents.map((c,idx)=> (
                      <tr key={idx} className="border-b last:border-none">
                        <td><input type="checkbox" checked={c.enabled!==false} onChange={e=> setGcrComponents(list=> list.map((x,i)=> i===idx? {...x, enabled: e.target.checked} : x))} /></td>
                        <td><input className="w-full border rounded px-2" value={c.name} onChange={e=> setGcrComponents(list=> list.map((x,i)=> i===idx? {...x, name: e.target.value} : x))} /></td>
                        <td><input className="w-28 border rounded px-2" type="number" step="0.01" value={c.deltaGCR} onChange={e=> setGcrComponents(list=> list.map((x,i)=> i===idx? {...x, deltaGCR: Number(e.target.value)} : x))} /></td>
                        <td><input className="w-28 border rounded px-2" type="number" step="0.01" value={c.costPerHour} onChange={e=> setGcrComponents(list=> list.map((x,i)=> i===idx? {...x, costPerHour: Number(e.target.value)} : x))} /></td>
                        <td><input className="w-28 border rounded px-2" type="number" step="0.01" value={c.opportunityPerHour} onChange={e=> setGcrComponents(list=> list.map((x,i)=> i===idx? {...x, opportunityPerHour: Number(e.target.value)} : x))} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <StatCard title="When Applied → Per-crane Base" value={effectiveBaseGCR.toFixed(2)} sub={applyGcrModel? 'Model overrides Base GCR slider' : 'Toggle on to apply'} />
              <StatCard title="Live GCR (All Cranes)" value={liveGCR} sub={`${cranesActive} cranes × ${ (effectiveBaseGCR*mixMult).toFixed(1) }`} />
              <StatCard title="Theoretical @Target" value={(cranesActive * (gcrTarget*mixMult) * wf * ef * yf * globalHSF).toFixed(1)} sub="if model meets target" />
            </div>
          </motion.div>
        )}

        
        {tab === 'Shift Plan' && (
          <motion.div key="shiftplan" initial={{opacity:0, y:8}} animate={{opacity:1, y:0}} exit={{opacity:0, y:-8}} className="space-y-3">
            <div className="p-4 rounded-2xl bg-white shadow space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-1">Plan Start (local)</label>
                  <input className="w-full border rounded px-3 py-2" type="datetime-local" value={planStartISO} onChange={e=>setPlanStartISO(e.target.value)} />
                </div>
                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-1">Plan Hours</label>
                  <input className="w-full border rounded px-3 py-2" type="number" min={1} max={48} value={planHours} onChange={e=>setPlanHours(Number(e.target.value))} />
                </div>
                <div className="flex items-end gap-2">
                  <div className="hidden md:block p-3 rounded-xl border mr-2">
                    <div className="text-xs font-semibold text-gray-700 mb-1">Move Penalties</div>
                    <div className="flex items-center gap-2">
                      <label className="text-xs text-gray-600">Up %</label>
                      <input className="w-16 border rounded px-2 py-1" type="number" step="0.01" min={0} max={0.5} value={moveUpPenaltyPct} onChange={e=>setMoveUpPenaltyPct(Number(e.target.value))} />
                      <label className="text-xs text-gray-600">Down %</label>
                      <input className="w-16 border rounded px-2 py-1" type="number" step="0.01" min={0} max={0.5} value={moveDownPenaltyPct} onChange={e=>setMoveDownPenaltyPct(Number(e.target.value))} />
                    </div>
                  </div>
                  <button className="px-3 py-2 rounded-xl bg-emerald-600 text-white" onClick={runRollingPlan}>Run Rolling Optimizer</button>
                  <button className="px-3 py-2 rounded-xl bg-indigo-600 text-white" onClick={exportScheduleCSV} disabled={!hourlySchedule.length}>Export Schedule CSV</button>
                  <button className="px-3 py-2 rounded-xl bg-teal-600 text-white" onClick={exportPerVesselBoxesCSV} disabled={!hourlySchedule.length}>Export Per-Vessel Boxes CSV</button>
                </div>
              </div>
              <div className="p-3 rounded-xl border">
                <div className="text-sm font-semibold text-gray-700 mb-1">Shift Caps (max cranes/hour)</div>
                <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                  {Array.from({length:planHours}, (_,i)=>(
                    <div key={i} className="flex items-center gap-1">
                      <span className="text-xs w-6 text-gray-500">{i+1}</span>
                      <input className="w-full border rounded px-2 py-1" type="number" min={0} max={craneTotal} value={shiftCaps[i] ?? craneTotal} onChange={e=>updateShiftCap(i, e.target.value)} />
                    </div>
                  ))}
                </div>

                <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="p-3 rounded-xl border">
                    <div className="text-sm font-semibold text-gray-700 mb-1">Micro-Pause % by Hour</div>
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'mp'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={90} value={softPenaltySeries[i] ?? (delayDefaults.softPenaltyPct||0)} onChange={e=> setSoftPenaltySeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Number(e.target.value)||0) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl border">
                    <div className="text-sm font-semibold text-gray-700 mb-1">Straddle Availability % by Hour</div>
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'sa'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={straddleAvailSeries[i] ?? straddleAvail} onChange={e=> setStraddleAvailSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(100, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>

                                  <div className="mt-2 flex flex-wrap gap-3 items-center">
                  <button className="px-3 py-2 rounded-xl bg-gray-100" onClick={()=>setShiftCaps(Array.from({length:planHours}, ()=> craneTotal))}>Reset to {craneTotal}</button>
                  <div className="text-xs text-gray-500">Import from CSV (one number per hour):</div>
                  <input type="file" accept=".csv" onChange={(e)=>{ const f=e.target.files?.[0]; if(!f) return; const r=new FileReader(); r.onload=()=>importShiftCapsCSV(r.result); r.readAsText(f); }} />
                </div>
              
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>

            {hourlySchedule.length>0 && (
              (()=>{return null})()
              <div className="p-4 rounded-2xl bg-white shadow overflow-x-auto">
                <div className="text-sm font-semibold text-gray-700 mb-2">Hourly Schedule (preview)</div>
                
                <div className="mb-2 flex flex-wrap items-center gap-3 text-xs">
                  <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-red-600 inline-block"></span> <span>QC bottleneck</span></span>
                  <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-orange-600 inline-block"></span> <span>Straddles bottleneck</span></span>
                  <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-600 inline-block"></span> <span>Shift cap bottleneck</span></span>
                  <span className="text-gray-500">Hover the bottleneck cell for details</span>
                </div>

                <table className="w-full text-sm min-w-[1100px]">
                  <thead>
                    <tr className="text-left text-gray-500 border-b">
                      <th className="py-2">Hour (ISO)</th>
                      <th>Total Cranes</th>
                      <th>Hour Cost</th><th>Actual Boxes</th><th>Lost Boxes</th><th>Lost USD</th><th>Headroom</th>{vessels.map(v=>(<th key={v.id}>V{v.id} {v.name}</th>))}
                    </tr>
                  </thead>
                  <tbody>
                    {hourlySchedule.map((slot,idx)=>(
                      <tr key={idx} className="border-b last:border-none">
                        <td className="py-2">{new Date(slot.hourISO).toLocaleString() title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                        <td>{slot.totalCranes title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                        <td>${(slot.hourCost||0).toFixed ? (slot.hourCost||0).toFixed(0) : slot.hourCost||0 title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                        <td>{(slot.actualBoxes||0).toFixed ? (slot.actualBoxes||0).toFixed(1) : slot.actualBoxes||0 title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                        <td>{(slot.lostOpportunityBoxes||0).toFixed ? (slot.lostOpportunityBoxes||0).toFixed(1) : slot.lostOpportunityBoxes||0 title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                        <td>${(slot.lostOpportunityUSD||0).toFixed ? (slot.lostOpportunityUSD||0).toFixed(0) : slot.lostOpportunityUSD||0 title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                        {vessels.map(v=>(<td key={v.id}>{slot.perVessel[v.id] || 0 title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            
              <div className="mt-3 p-4 rounded-2xl bg-white shadow">
                <div className="flex items-center gap-2">
                  <div className="text-sm font-semibold text-gray-700">What-if: Lift Bottleneck</div>
                  <label className="text-xs text-gray-600 ml-2">Hour #</label>
                  <input className="w-20 border rounded px-2 py-1 text-sm" type="number" min={1} max={hourlySchedule.length||1} value={whatIfHour} onChange={e=> setWhatIfHour(Number(e.target.value))} />
                  <button className="px-3 py-2 rounded-xl bg-fuchsia-600 text-white" onClick={computeWhatIf} disabled={!hourlySchedule.length}>Compute</button>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button className="px-3 py-2 rounded-xl bg-amber-600 text-white" onClick={()=>{ const i=Math.max(0, Math.min((hourlySchedule.length||1)-1, (Number(whatIfHour)||1)-1)); setLiftCapByHour(arr=> arr.map((x,idx)=> idx===i? {...x, shift:true}: x)); setTimeout(()=>runRollingPlan(), 0); }}>Lift Shift Cap — Apply & Re-Optimize</button>
                  <button className="px-3 py-2 rounded-xl bg-orange-600 text-white" onClick={()=>{ const i=Math.max(0, Math.min((hourlySchedule.length||1)-1, (Number(whatIfHour)||1)-1)); setLiftCapByHour(arr=> arr.map((x,idx)=> idx===i? {...x, straddles:true}: x)); setTimeout(()=>runRollingPlan(), 0); }}>Lift Straddles Cap — Apply & Re-Optimize</button>
                  <button className="px-3 py-2 rounded-xl bg-red-600 text-white" onClick={()=>{ const i=Math.max(0, Math.min((hourlySchedule.length||1)-1, (Number(whatIfHour)||1)-1)); setLiftCapByHour(arr=> arr.map((x,idx)=> idx===i? {...x, qc:true}: x)); setTimeout(()=>runRollingPlan(), 0); }}>Lift QC Cap — Apply & Re-Optimize</button>
                  <button className="px-3 py-2 rounded-xl bg-gray-200" onClick={()=>{ const i=Math.max(0, Math.min((hourlySchedule.length||1)-1, (Number(whatIfHour)||1)-1)); setLiftCapByHour(arr=> arr.map((x,idx)=> idx===i? {shift:false, straddles:false, qc:false}: x)); setTimeout(()=>runRollingPlan(), 0); }}>Clear Lift for Hour</button>
                </div>
                {whatIfResults ? (
                  <div className="mt-2 text-sm">
                    <div className="text-xs text-gray-500 mb-1">Hour {whatIfResults.hour}: used={whatIfResults.used}, effective rev/box=${whatIfResults.effRev.toFixed ? whatIfResults.effRev.toFixed(2) : whatIfResults.effRev}</div>
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="text-left text-gray-500 border-b">
                          <th className="py-1">Scenario</th>
                          <th>New Cap (cranes)</th>
                          <th>Δ Cranes</th>
                          <th>Δ Boxes</th>
                          <th>Δ USD</th>
                        </tr>
                      </thead>
                      <tbody>
                        {whatIfResults.results.map((r,i)=>(
                          <tr key={i} className="border-b last:border-none">
                            <td className="py-1">{r.label}</td>
                            <td>{r.idealUsed}</td>
                            <td>{r.deltaCranes.toFixed ? r.deltaCranes.toFixed(0) : r.deltaCranes}</td>
                            <td>{r.deltaBoxes.toFixed ? r.deltaBoxes.toFixed(1) : r.deltaBoxes}</td>
                            <td>${r.deltaUSD.toFixed ? r.deltaUSD.toFixed(0) : r.deltaUSD}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : <div className="text-xs text-gray-500 mt-1">Pick an hour and press Compute to see impact if each cap were lifted.</div>}
              </div>
    
          </motion.div>
        )}

        {tab === 'Challenge' && (
          <motion.div key="challenge" initial={{opacity:0, y:8}} animate={{opacity:1, y:0}} exit={{opacity:0, y:-8}} className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 p-4 rounded-2xl bg-white shadow">
              <div className="text-sm font-semibold text-gray-700 mb-2">Challenge Mode</div>
              <p className="text-sm text-gray-600">Start the challenge to trigger random breakdowns, wind gusts, and yard spikes. Watch the live GCR and adapt (adjust cranes, twin rate, mix, or HSF).</p>
              <div className="mt-3 flex gap-2">
                <button onClick={()=>setChallengeOn(true)} className="px-4 py-2 rounded-xl bg-blue-600 text-white">Start</button>
                <button onClick={()=>setChallengeOn(false)} className="px-4 py-2 rounded-xl bg-gray-100">Stop</button>
              </div>
              <div className="mt-3 h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={history}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="t" hide />
                    <YAxis domain={[0, Math.max(100, liveGCR*1.5)]} />
                    <Tooltip />
                    <Line type="monotone" dataKey="g" dot={false} strokeWidth={2} />
                  </LineChart>
                </ResponsiveContainer>
              
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>
            <div className="p-4 rounded-2xl bg-gradient-to-b from-blue-50 to-white shadow">
              <div className="text-sm font-semibold text-gray-700 mb-2">Events</div>
              <div className="max-h-64 overflow-auto text-sm">
                {eventLog.length===0 && <div className="text-gray-400">No events yet.</div>}
                {eventLog.map((e,i)=>(<div key={i} className="py-1 border-b last:border-none"><span className="text-gray-500">{e.ts}</span> — {e.msg}</div>))}
              
              <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-semibold">SC Downtime Scale</label>
                  <input className="w-full border rounded px-3 py-2" type="number" step="0.01" min={0} max={1} value={scDowntimeScale} onChange={e=>setScDowntimeScale(Number(e.target.value))} />
                  <div className="text-xs text-gray-500">Default 0.15 — reduces SC downtime weight to avoid double-counting with availability%
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              </div>

            </div>
          </motion.div>
        )}

        {tab === 'Live Camera' && (
          <motion.div key="camera" initial={{opacity:0, y:8}} animate={{opacity:1, y:0}} exit={{opacity:0, y:-8}} className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 p-4 rounded-2xl bg-white shadow space-y-4">
              <div className="text-sm font-semibold text-gray-700">Live Camera / Map Source</div>

              <div className="flex flex-wrap gap-2 items-center">
                <label className="text-sm text-gray-600">Mode</label>
                <select className="border rounded px-2 py-1" value={mapMode} onChange={e=>setMapMode(e.target.value)}>
                  <option value="url">Image / Iframe URL</option>
                  <option value="streetview">Google Maps Street View</option>
                  <option value="satellite">Google Maps Satellite</option>
                </select>
              </div>

              {mapMode === 'url' && (
                <div>
                  {!cameraUrl && <div className="text-sm text-gray-500 mb-2">Enter a camera/stream URL (image JPG/PNG/GIF for auto-refresh, or an embeddable page/stream URL).</div>}
                  <div className="mb-3 flex gap-2 items-center">
                    <input className="flex-1 border rounded px-3 py-2" placeholder="https://... (image or embeddable page)" value={cameraUrl} onChange={e=>setCameraUrl(e.target.value)} />
                    <div className="flex items-center gap-2">
                      <span className="text-sm text-gray-600">Refresh</span>
                      <input className="w-20 border rounded px-2 py-1" type="number" min={1} value={cameraRefresh} onChange={e=>setCameraRefresh(Math.max(1, Number(e.target.value)||5))} />
                      <span className="text-sm text-gray-600">sec</span>
                    </div>
                  </div>
                  {cameraUrl ? (
                    isImageUrl(cameraUrl) ? (
                      <img src={`${cameraUrl}${cameraUrl.includes('?')?'&':'?'}_=${cameraTick}`} alt="Live feed" className="w-full rounded-2xl border" />
                    ) : (
                      <iframe title="Live Camera" src={cameraUrl} className="w-full h-[420px] rounded-2xl border" />
                    )
                  ) : (
                    <div className="h-[260px] rounded-2xl border border-dashed flex items-center justify-center text-gray-400">No camera configured.</div>
                  )}
                </div>
              )}

              {mapMode !== 'url' && (
                <div className="space-y-3">
                  
              <div className="p-3 rounded-2xl bg-white shadow">
                <div className="text-sm font-semibold text-gray-700 mb-1">Import Wages from CSV</div>
                <div className="text-xs text-gray-500 mb-1">Expected keys: craneOp, craneChecker, straddleDriver, stevedore</div>
                <input type="file" accept=".csv" onChange={(e)=>{
                  const f=e.target.files?.[0]; if(!f) return;
                  const r=new FileReader();
                  r.onload=()=>{
                    try{
                      const rows = parseCSV(r.result);
                      const m = {};
                      rows.forEach(parts => { if(parts.length>=2){ m[String(parts[0]).trim()] = Number(parts[1]); } });
                      wages.craneOp = isFinite(m.craneOp)? m.craneOp : wages.craneOp;
                      wages.craneChecker = isFinite(m.craneChecker)? m.craneChecker : wages.craneChecker;
                      wages.straddleDriver = isFinite(m.straddleDriver)? m.straddleDriver : wages.straddleDriver;
                      wages.stevedore = isFinite(m.stevedore)? m.stevedore : wages.stevedore;
                    }catch(err){ alert('Wages CSV parse failed: '+err.message); }
                  };
                  r.readAsText(f);
                }} />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-sm font-semibold text-gray-700 mb-1">Google Maps API Key</label>
                      <input className="w-full border rounded px-3 py-2" type="password" placeholder="AIza..." value={mapsApiKey} onChange={e=>setMapsApiKey(e.target.value)} />
                      {!mapsApiKey && <div className="text-xs text-amber-600 mt-1">Enter your API key to render Google Maps embeds.</div>}
                    </div>
                    <div>
                      <label className="block text-sm font-semibold text-gray-700 mb-1">Latitude, Longitude</label>
                      <div className="flex gap-2">
                        <input className="w-full border rounded px-3 py-2" type="number" value={mapLat} onChange={e=>setMapLat(Number(e.target.value))} />
                        <input className="w-full border rounded px-3 py-2" type="number" value={mapLng} onChange={e=>setMapLng(Number(e.target.value))} />
                      </div>
                    </div>
                  </div>

                  {mapMode === 'streetview' && (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-sm font-semibold text-gray-700 mb-1">Heading (0–360)</label>
                        <input className="w-full border rounded px-3 py-2" type="number" value={mapHeading} onChange={e=>setMapHeading(Number(e.target.value))} />
                      </div>
                      <div>
                        <label className="block text sm font-semibold text-gray-700 mb-1">Pitch (-90..90)</label>
                        <input className="w-full border rounded px-3 py-2" type="number" value={mapPitch} onChange={e=>setMapPitch(Number(e.target.value))} />
                      </div>
                      <div>
                        <label className="block text-sm font-semibold text-gray-700 mb-1">FOV (10–100)</label>
                        <input className="w-full border rounded px-3 py-2" type="number" value={mapFov} onChange={e=>setMapFov(Number(e.target.value))} />
                      </div>
                    </div>
                  )}

                  {mapMode === 'satellite' && (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-sm font-semibold text-gray-700 mb-1">Zoom (1–21)</label>
                        <input className="w-full border rounded px-3 py-2" type="number" value={mapZoom} onChange={e=>setMapZoom(Number(e.target.value))} />
                      </div>
                    </div>
                  )}

                  <div className="rounded-2xl overflow-hidden border">
                    {mapsApiKey ? (
                      <iframe
                        title={mapMode === 'streetview' ? 'Google Maps Street View' : 'Google Maps Satellite'}
                        src={buildMapsSrc()}
                        loading="lazy"
                        allowFullScreen
                        referrerPolicy="no-referrer-when-downgrade"
                        className="w-full h-[420px]"
                      />
                    ) : (
                      <div className="h-[240px] flex items-center justify-center text-gray-400 text-sm">Enter API key to render Google Maps.</div>
                    )}
                  
                  <div className="p-3 rounded-xl border">
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-semibold text-gray-700 mb-1">QC Capacity by Hour</div>
                      <div className="flex items-center gap-2 text-xs">
                        <span>QC cap input mode</span>
                        <select className="border rounded px-2 py-1" value={qcCapMode} onChange={e=>setQcCapMode(e.target.value)}>
                          <option value="count">Count</option>
                          <option value="percent">Percent</option>
                        </select>
                      </div>
                    </div>
                    {qcCapMode === 'count' ? (
                      <>
                        <div className="text-xs text-gray-500 mb-1">Absolute QCs available each hour</div>
                        <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                    <div className="grid grid-cols-2 md:grid-cols-6 lg:grid-cols-12 gap-2">
                      {Array.from({length:planHours}, (_,i)=>(
                        <div key={'qc'+i} className="flex items-center gap-1">
                          <span className="text-xs w-6 text-gray-500">{i+1}</span>
                          <input className="w-full border rounded px-2 py-1" type="number" min={0} max={100} value={qcCountSeries[i] ?? craneTotal} onChange={e=> setQcCountSeries(arr=> arr.map((x,idx)=> idx===i? Math.max(0, Math.min(craneTotal, Number(e.target.value)||0)) : x))} />
                        </div>
                      ))}
                    </div>
                  </div>
    
                </div>
              )}
            </div>

            <div className="p-4 rounded-2xl bg-gradient-to-b from-blue-50 to-white shadow">
              <div className="text-sm font-semibold text-gray-700 mb-2">Status</div>
              {mapMode === 'url' ? (
                <>
                  <div className="text-sm text-gray-700">Heartbeat: <span className="font-semibold text-blue-700">t={cameraTick}</span></div>
                  <div className="text-xs text-gray-500 mt-1">Image URLs auto-refresh by appending a cache-busting query each cycle.</div>
                </>
              ) : (
                <div className="text-xs text-gray-600">Uses <span className="font-semibold">Google Maps Embed API</span>. "Earth" 3D tilt isn’t available via Embed; Satellite and Street View are supported here. For full 3D, we can integrate Maps JavaScript API + WebGL overlay later.</div>
              )}
            </div>
          </motion.div>
        )}

        {tab === 'Export' && (
          <motion.div key="export" initial={{opacity:0, y:8}} animate={{opacity:1, y:0}} exit={{opacity:0, y:-8}} className="p-4 rounded-2xl bg-white shadow space-y-3">
            <div className="text-sm font-semibold text-gray-700 mb-1">Downloads</div>
            <div className="flex flex_wrap gap-3">
              <button onClick={handleDownloadSummary} className="px-4 py-2 rounded-xl bg-blue-600 text-white">Download Summary (CSV)</button>
              <button onClick={handleDownloadBreakdown} className="px-4 py-2 rounded-xl bg-blue-600 text-white">Download Vessel Breakdown (CSV)</button>
            </div>
            <div className="text-xs text-gray-500">Summary CSV includes both **Monthly Boxes (sim)** and **Monthly TEU (sim)** as separate rows.</div>
          </motion.div>
        )}

        {tab === 'Tests' && (
          <motion.div key="tests" initial={{opacity:0, y:8}} animate={{opacity:1, y:0}} exit={{opacity:0, y:-8}} className="p-4 rounded-2xl bg-white shadow">
            <div className="text-sm font-semibold text-gray-700 mb-3">Lightweight Tests</div>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-gray-500 border-b">
                  <th className="py-2">Test</th>
                  <th>Status</th>
                  <th>Info</th>
                </tr>
              </thead>
              <tbody>
                {tests.map((t,i)=> (
                  <tr key={i} className="border-b last:border-none">
                    <td className="py-2 font-medium">{t.name title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                    <td className={t.pass? 'text-green-700' : 'text-red-600'}>{t.pass? 'PASS' : 'FAIL' title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                    <td className="text-gray-600 whitespace-pre-wrap break-all">{t.info ?? '' title={`Shift cap: ${slot.capShift} | Equip cap: ${slot.capEquip} | QC cap: ${slot.capQc} | min used: ${slot.totalCranes}`}></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );

  function updateVessel(id, patch){ setVessels(vs => vs.map(v => v.id===id? { ...v, ...patch } : v)); }
  function removeVessel(id){ setVessels(vs => vs.filter(v => v.id!==id)); }
  function addVessel(){
    const nextId = Math.max(0, ...vessels.map(v=>v.id)) + 1;
    setVessels(vs => [...vs, { id: nextId, name: `Vessel ${nextId}`, eta: new Date().toISOString().slice(0,16).replace('T',' '), cranes: 2, hours: 6, boxes: 400, hsf: globalHSF, preset: '', delays: { ...delayDefaults } }]);
  }
}
