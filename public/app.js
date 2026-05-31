const canvas = document.getElementById('mainCanvas');
const ctx = canvas.getContext('2d');

const GRID_SIZE = 50;
const CANVAS_WIDTH = canvas.width;
const CANVAS_HEIGHT = canvas.height;
const COATING_START_X = 120;
const COATING_WIDTH = CANVAS_WIDTH - COATING_START_X - 50;
const COATING_HEIGHT = CANVAS_HEIGHT - 100;
const CELL_WIDTH = COATING_WIDTH / GRID_SIZE;
const CELL_HEIGHT = COATING_HEIGHT / GRID_SIZE;

const DryingDynamics = {
  HeatTransfer: {
    compute(params, temp, distFromSurface) {
      const { airSpeed, temperature } = params;
      const heatTransferCoeff = 0.05 + airSpeed * 0.02;
      const depthFactor = 1.0 - distFromSurface * 0.3;
      return (temperature - temp) * heatTransferCoeff * depthFactor;
    }
  },

  Diffusion: {
    compute(params, distFromSurface) {
      const { coatingThickness } = params;
      const thicknessFactor = coatingThickness / 150;
      const thicknessBarrier = 1.0 / (1.0 + thicknessFactor * 2.0);
      const depthBarrier = 1.0 / (1.0 + distFromSurface * thicknessFactor * 2.0);
      return thicknessBarrier * depthBarrier;
    }
  },

  MassTransfer: {
    compute(params, temp, distFromSurface, diffusionFactor, crustResistance) {
      const { airSpeed, initialSolventRatio } = params;
      const baseK = 0.1 + airSpeed * 0.05;
      const tempFactor = temp / 100;
      const depthFactor = 1.0 - distFromSurface * 0.3;
      return baseK * tempFactor * depthFactor * diffusionFactor * crustResistance;
    }
  },

  CrustFormation: {
    solventSaturationVaporPressure(temp) {
      const P0 = 101.325;
      const deltaH = 38000;
      const R = 8.314;
      return P0 * Math.exp(-deltaH / (R * (temp + 273.15)));
    },

    concentrationThreshold(temp) {
      const P_atm = 101.325;
      const P_sat = this.solventSaturationVaporPressure(temp);
      return Math.max(0.3, Math.min(0.8, (P_sat / P_atm) * 2.0));
    },

    detect(params, state, currentTime, surfaceBefore, surfaceAfter) {
      if (state.crustFormed) {
        return { crustFormed: true, crustTime: state.crustTime, crustResistance: 0.25 };
      }

      const { airSpeed, temperature, initialSolventRatio } = params;
      const gridSize = state.solventGrid.length;

      const surfaceAvgSolvent = surfaceAfter;
      const prevSurfaceAvgSolvent = surfaceBefore;

      const surfaceLossRate = (prevSurfaceAvgSolvent - surfaceAvgSolvent) / Math.max(0.1, state.dt || 0.1);

      let internalAvgSolvent = 0;
      for (let j = 0; j < gridSize; j++) {
        internalAvgSolvent += state.solventGrid[Math.floor(gridSize * 0.3)][j];
      }
      internalAvgSolvent /= gridSize;

      const concGradient = internalAvgSolvent - surfaceAvgSolvent;

      const gradientRatio = concGradient / Math.max(0.01, surfaceAvgSolvent);
      const lossRatio = surfaceLossRate / Math.max(0.01, initialSolventRatio);

      const windFactor = airSpeed / 2.0;
      const tempFactor = (temperature - 60) / 60.0;

      const crustLikelihood = gradientRatio * 0.5 + lossRatio * 100 * windFactor * Math.max(0.1, tempFactor);

      const shouldFormCrust = crustLikelihood > 0.03 && concGradient >= initialSolventRatio * 0.001;

      if (shouldFormCrust) {
        return { crustFormed: true, crustTime: currentTime, crustResistance: 0.25 };
      }
      return { crustFormed: false, crustTime: -1, crustResistance: 1.0 };
    }
  },

  classifyStage(params, state) {
    const { initialSolventRatio } = params;
    const gridSize = state.solventGrid.length;

    let surfaceAvg = 0;
    let totalAvg = 0;
    for (let j = 0; j < gridSize; j++) {
      surfaceAvg += state.solventGrid[0][j];
      for (let i = 0; i < gridSize; i++) {
        totalAvg += state.solventGrid[i][j];
      }
    }
    surfaceAvg /= gridSize;
    totalAvg /= (gridSize * gridSize);

    const surfaceRatio = surfaceAvg / initialSolventRatio;
    const avgRatio = totalAvg / initialSolventRatio;

    if (state.crustFormed) {
      return { stage: 'crust_post', display: '结皮后阶段' };
    }
    if (surfaceRatio > 0.5 && avgRatio > 0.7) {
      return { stage: 'constant_rate', display: '恒速段' };
    }
    if (surfaceRatio > 0.05) {
      return { stage: 'falling_rate', display: '降速段' };
    }
    return { stage: 'late_stage', display: '干燥末期' };
  }
};

let state = {
  isRunning: false,
  isPaused: false,
  currentTime: 0,
  displayMode: 'temperature',
  parameterId: null,
  temperatureGrid: [],
  solventGrid: [],
  airParticles: [],
  crustFormed: false,
  crustTime: -1,
  prevSurfaceSolvent: 0,
  dt: 0.1,
  dryingStage: 'none',
  constantRateDuration: 0,
  fallingRateStart: -1,
  solventLossHistory: [],
  params: {
    temperature: 100,
    airSpeed: 2,
    initialSolventRatio: 40,
    coatingThickness: 150,
    simTime: 30
  }
};

function initGrids() {
  state.temperatureGrid = [];
  state.solventGrid = [];
  for (let i = 0; i < GRID_SIZE; i++) {
    state.temperatureGrid[i] = [];
    state.solventGrid[i] = [];
    for (let j = 0; j < GRID_SIZE; j++) {
      state.temperatureGrid[i][j] = 25;
      state.solventGrid[i][j] = state.params.initialSolventRatio;
    }
  }
  state.crustFormed = false;
  state.crustTime = -1;
  state.prevSurfaceSolvent = state.params.initialSolventRatio;
  state.dt = 0.1;
  state.dryingStage = 'none';
  state.constantRateDuration = 0;
  state.fallingRateStart = -1;
  state.solventLossHistory = [];

  state.airParticles = [];
  for (let i = 0; i < 30; i++) {
    state.airParticles.push({
      x: Math.random() * COATING_START_X,
      y: 50 + Math.random() * COATING_HEIGHT,
      speed: 1 + Math.random() * 2,
      size: 2 + Math.random() * 4
    });
  }
}

function getTemperatureColor(temp, maxTemp) {
  const ratio = Math.min(Math.max((temp - 25) / (maxTemp - 25), 0), 1);
  if (ratio < 0.15) return `rgb(${26}, ${26}, ${138})`;
  if (ratio < 0.3) return `rgb(${0}, ${102}, ${255})`;
  if (ratio < 0.45) return `rgb(${0}, ${212}, ${255})`;
  if (ratio < 0.6) return `rgb(${0}, ${255}, ${136})`;
  if (ratio < 0.75) return `rgb(${255}, ${255}, ${0})`;
  if (ratio < 0.9) return `rgb(${255}, ${136}, ${0})`;
  return `rgb(${255}, ${0}, ${0})`;
}

function getSolventColor(solventRatio) {
  const ratio = Math.min(Math.max(solventRatio, 0), 1);
  const r = Math.floor(30 + ratio * 80);
  const g = Math.floor(80 + ratio * 180);
  const b = Math.floor(120 + ratio * 135);
  return `rgb(${r}, ${g}, ${b})`;
}

function drawCoating() {
  const maxTemp = state.params.temperature;

  for (let i = 0; i < GRID_SIZE; i++) {
    for (let j = 0; j < GRID_SIZE; j++) {
      const x = COATING_START_X + j * CELL_WIDTH;
      const y = 50 + i * CELL_HEIGHT;

      if (state.displayMode === 'temperature') {
        ctx.fillStyle = getTemperatureColor(state.temperatureGrid[i][j], maxTemp);
        ctx.fillRect(x, y, CELL_WIDTH + 0.5, CELL_HEIGHT + 0.5);
      } else if (state.displayMode === 'solvent') {
        ctx.fillStyle = getSolventColor(state.solventGrid[i][j] / state.params.initialSolventRatio);
        ctx.fillRect(x, y, CELL_WIDTH + 0.5, CELL_HEIGHT + 0.5);
      } else {
        const tempColor = getTemperatureColor(state.temperatureGrid[i][j], maxTemp);
        const solventAlpha = state.solventGrid[i][j] / state.params.initialSolventRatio * 0.6;
        ctx.fillStyle = tempColor;
        ctx.fillRect(x, y, CELL_WIDTH + 0.5, CELL_HEIGHT + 0.5);
        ctx.fillStyle = `rgba(0, 200, 255, ${solventAlpha})`;
        ctx.fillRect(x, y, CELL_WIDTH + 0.5, CELL_HEIGHT + 0.5);
      }
    }
  }

  if (state.crustFormed) {
    const crustY = 50;
    ctx.strokeStyle = 'rgba(255, 80, 80, 0.9)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(COATING_START_X, crustY);
    ctx.lineTo(COATING_START_X + COATING_WIDTH, crustY);
    ctx.stroke();

    ctx.fillStyle = 'rgba(255, 80, 80, 0.2)';
    ctx.fillRect(COATING_START_X, crustY, COATING_WIDTH, CELL_HEIGHT * 2);

    ctx.fillStyle = '#ff5050';
    ctx.font = 'bold 13px Microsoft YaHei';
    ctx.textAlign = 'left';
    ctx.fillText('结皮 (t=' + state.crustTime.toFixed(1) + 's)', COATING_START_X + 5, crustY + 16);
  }

  ctx.strokeStyle = 'rgba(0, 212, 255, 0.5)';
  ctx.lineWidth = 2;
  ctx.strokeRect(COATING_START_X, 50, COATING_WIDTH, COATING_HEIGHT);

  drawResidualMarkers();
}

function drawResidualMarkers() {
  const layers = [
    { y: 50 + CELL_HEIGHT * 1, label: '表面', color: 'rgba(255, 200, 0, 0.8)' },
    { y: 50 + COATING_HEIGHT / 2, label: '中间', color: 'rgba(0, 255, 136, 0.8)' },
    { y: 50 + COATING_HEIGHT - CELL_HEIGHT * 2, label: '底部', color: 'rgba(255, 100, 200, 0.8)' }
  ];

  layers.forEach(layer => {
    ctx.strokeStyle = layer.color;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(COATING_START_X, layer.y);
    ctx.lineTo(COATING_START_X + COATING_WIDTH, layer.y);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = layer.color;
    ctx.font = '11px Microsoft YaHei';
    ctx.textAlign = 'right';
    ctx.fillText(layer.label, COATING_START_X + COATING_WIDTH + 45, layer.y + 4);
  });
}

function drawAirFlow() {
  const gradient = ctx.createLinearGradient(0, 50, COATING_START_X, 50);
  gradient.addColorStop(0, 'rgba(255, 150, 50, 0)');
  gradient.addColorStop(0.5, `rgba(255, 150, 50, ${0.1 + state.params.airSpeed * 0.05})`);
  gradient.addColorStop(1, `rgba(255, 200, 50, ${0.2 + state.params.airSpeed * 0.08})`);

  ctx.fillStyle = gradient;
  ctx.fillRect(0, 50, COATING_START_X, COATING_HEIGHT);

  state.airParticles.forEach(particle => {
    const alpha = 0.3 + (particle.y - 50) / COATING_HEIGHT * 0.5;
    ctx.fillStyle = `rgba(255, 220, 100, ${alpha})`;
    ctx.beginPath();
    ctx.arc(particle.x, particle.y, particle.size, 0, Math.PI * 2);
    ctx.fill();
  });

  ctx.fillStyle = '#ff8800';
  for (let i = 0; i < 5; i++) {
    const arrowY = 80 + i * 80;
    ctx.beginPath();
    ctx.moveTo(20, arrowY);
    ctx.lineTo(90, arrowY);
    ctx.lineTo(80, arrowY - 8);
    ctx.moveTo(90, arrowY);
    ctx.lineTo(80, arrowY + 8);
    ctx.strokeStyle = '#ff8800';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  ctx.fillStyle = '#aaa';
  ctx.font = '14px Microsoft YaHei';
  ctx.textAlign = 'center';
  ctx.fillText(`T = ${state.params.temperature}°C`, COATING_START_X / 2, 35);
  ctx.fillText(`v = ${state.params.airSpeed.toFixed(1)} m/s`, COATING_START_X / 2, CANVAS_HEIGHT - 20);
}

function updateAirParticles() {
  state.airParticles.forEach(particle => {
    particle.x += particle.speed * state.params.airSpeed * 0.5;
    if (particle.x > COATING_START_X) {
      particle.x = 0;
      particle.y = 50 + Math.random() * COATING_HEIGHT;
    }
  });
}

function simulateStep() {
  const gridSize = state.solventGrid.length;
  const dt = 0.1;
  state.dt = dt;

  const surfaceAvgBefore = state.prevSurfaceSolvent;

  let totalEvap = 0;

  const crustResistance = state.crustFormed ? 0.25 : 1.0;

  for (let i = 0; i < gridSize; i++) {
    for (let j = 0; j < gridSize; j++) {
      const distFromSurface = i / gridSize;

      const heatDelta = DryingDynamics.HeatTransfer.compute(
        state.params, state.temperatureGrid[i][j], distFromSurface
      );
      state.temperatureGrid[i][j] += heatDelta * dt * 0.5;

      if (state.solventGrid[i][j] > 0) {
        const diffusionFactor = DryingDynamics.Diffusion.compute(state.params, distFromSurface);
        const evapRate = DryingDynamics.MassTransfer.compute(
          state.params, state.temperatureGrid[i][j], distFromSurface,
          diffusionFactor, crustResistance
        );
        const actualEvap = Math.min(evapRate * 0.5 * dt, state.solventGrid[i][j]);
        state.solventGrid[i][j] -= actualEvap;
        totalEvap += actualEvap;
      }
    }
  }

  let surfaceAvgAfter = 0;
  for (let j = 0; j < gridSize; j++) {
    surfaceAvgAfter += state.solventGrid[0][j];
  }
  surfaceAvgAfter /= gridSize;

  state.prevSurfaceSolvent = surfaceAvgAfter;

  const crustResult = DryingDynamics.CrustFormation.detect(state.params, state, state.currentTime, surfaceAvgBefore, surfaceAvgAfter);
  if (crustResult.crustFormed && !state.crustFormed) {
    state.crustFormed = true;
    state.crustTime = state.currentTime;
  }

  const stageResult = DryingDynamics.classifyStage(state.params, state);
  state.dryingStage = stageResult.stage;
  if (stageResult.stage === 'constant_rate') {
    state.constantRateDuration += dt;
  }
  if (stageResult.stage === 'falling_rate' && state.fallingRateStart < 0) {
    state.fallingRateStart = state.currentTime;
  }

  if (state.solventLossHistory.length < 200) {
    state.solventLossHistory.push({
      t: state.currentTime,
      loss: totalEvap,
      stage: stageResult.stage
    });
  }

  return totalEvap;
}

function updateDataDisplay(evapRate) {
  let avgTemp = 0;
  let avgSolvent = 0;
  let surfaceResidual = 0;
  let middleResidual = 0;
  let bottomResidual = 0;

  for (let i = 0; i < GRID_SIZE; i++) {
    for (let j = 0; j < GRID_SIZE; j++) {
      avgTemp += state.temperatureGrid[i][j];
      avgSolvent += state.solventGrid[i][j];
    }
  }

  for (let j = 0; j < GRID_SIZE; j++) {
    surfaceResidual += state.solventGrid[0][j];
    middleResidual += state.solventGrid[Math.floor(GRID_SIZE / 2)][j];
    bottomResidual += state.solventGrid[GRID_SIZE - 1][j];
  }
  surfaceResidual = (surfaceResidual / GRID_SIZE) / state.params.initialSolventRatio * 100;
  middleResidual = (middleResidual / GRID_SIZE) / state.params.initialSolventRatio * 100;
  bottomResidual = (bottomResidual / GRID_SIZE) / state.params.initialSolventRatio * 100;

  avgTemp /= (GRID_SIZE * GRID_SIZE);
  avgSolvent /= (GRID_SIZE * GRID_SIZE);

  const initial = state.params.initialSolventRatio;
  const porosity = (initial - avgSolvent) / initial * 60;
  const progress = (state.currentTime / state.params.simTime) * 100;
  const totalResidual = avgSolvent / initial * 100;

  document.getElementById('evapRate').textContent = (evapRate * 100).toFixed(2);
  document.getElementById('avgTemp').textContent = avgTemp.toFixed(1);
  document.getElementById('solventResidual').textContent = (avgSolvent).toFixed(1);
  document.getElementById('porosity').textContent = Math.max(0, porosity).toFixed(1);
  document.getElementById('progress').textContent = progress.toFixed(0);
  document.getElementById('maxTempLabel').textContent = state.params.temperature + '°C';

  if (document.getElementById('surfaceResidual')) {
    document.getElementById('surfaceResidual').textContent = surfaceResidual.toFixed(1);
    document.getElementById('middleResidual').textContent = middleResidual.toFixed(1);
    document.getElementById('bottomResidual').textContent = bottomResidual.toFixed(1);
    document.getElementById('totalResidual').textContent = totalResidual.toFixed(1);
  }

  if (document.getElementById('crustStatus')) {
    if (state.crustFormed) {
      document.getElementById('crustStatus').textContent = '已结皮 @ ' + state.crustTime.toFixed(1) + 's';
      document.getElementById('crustStatus').className = 'crust-badge crust-formed';
    } else {
      const threshold = DryingDynamics.CrustFormation.concentrationThreshold(state.params.temperature);
      const absoluteThreshold = state.params.initialSolventRatio * threshold;
      const progressToCrust = surfaceResidual / (absoluteThreshold / state.params.initialSolventRatio * 100);
      if (progressToCrust < 1) {
        document.getElementById('crustStatus').textContent = '结皮临界 ' + Math.min(100, progressToCrust * 100).toFixed(0) + '%';
        document.getElementById('crustStatus').className = 'crust-badge crust-pending';
      } else {
        document.getElementById('crustStatus').textContent = '未结皮';
        document.getElementById('crustStatus').className = 'crust-badge crust-none';
      }
    }
  }

  if (document.getElementById('dryingStage')) {
    const stageDisplayMap = {
      'constant_rate': { text: '恒速段', cls: 'stage-constant' },
      'falling_rate': { text: '降速段', cls: 'stage-falling' },
      'crust_post': { text: '结皮后', cls: 'stage-crust' },
      'late_stage': { text: '干燥末期', cls: 'stage-late' },
      'none': { text: '未开始', cls: 'stage-none' }
    };
    const sd = stageDisplayMap[state.dryingStage] || stageDisplayMap['none'];
    document.getElementById('dryingStage').textContent = sd.text;
    document.getElementById('dryingStage').className = 'stage-badge ' + sd.cls;
  }

  if (document.getElementById('constantRateDuration')) {
    document.getElementById('constantRateDuration').textContent = state.constantRateDuration.toFixed(1);
  }
  if (document.getElementById('fallingRateStart')) {
    document.getElementById('fallingRateStart').textContent = state.fallingRateStart > 0 ? state.fallingRateStart.toFixed(1) : '—';
  }
}

function draw() {
  ctx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
  drawAirFlow();
  drawCoating();

  ctx.fillStyle = '#aaa';
  ctx.font = '12px Microsoft YaHei';
  ctx.textAlign = 'right';
  ctx.fillText(`时间: ${state.currentTime.toFixed(1)}s`, CANVAS_WIDTH - 20, 30);
}

let lastTime = 0;
function animate(timestamp) {
  const deltaTime = (timestamp - lastTime) / 1000;
  lastTime = timestamp;

  if (state.isRunning && !state.isPaused) {
    state.currentTime += deltaTime;

    if (state.currentTime >= state.params.simTime) {
      state.currentTime = state.params.simTime;
      state.isRunning = false;
      document.getElementById('startBtn').disabled = false;
      document.getElementById('pauseBtn').disabled = true;
      document.getElementById('startBtn').textContent = '重新开始';
    }

    const evapRate = simulateStep();
    updateAirParticles();
    updateDataDisplay(evapRate);
  }

  draw();
  requestAnimationFrame(animate);
}

function updateSliderDisplay() {
  document.getElementById('tempValue').textContent = document.getElementById('temperature').value;
  document.getElementById('speedValue').textContent = parseFloat(document.getElementById('airSpeed').value).toFixed(1);
  document.getElementById('solventValue').textContent = document.getElementById('solventRatio').value;
  document.getElementById('thicknessValue').textContent = document.getElementById('coatingThickness').value;
  document.getElementById('timeValue').textContent = document.getElementById('simTime').value;
}

function readParams() {
  state.params = {
    temperature: parseFloat(document.getElementById('temperature').value),
    airSpeed: parseFloat(document.getElementById('airSpeed').value),
    initialSolventRatio: parseFloat(document.getElementById('solventRatio').value),
    coatingThickness: parseFloat(document.getElementById('coatingThickness').value),
    simTime: parseFloat(document.getElementById('simTime').value)
  };
}

async function saveParameters() {
  try {
    const response = await fetch('/api/parameters', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        temperature: state.params.temperature,
        airSpeed: state.params.airSpeed,
        initialSolventRatio: state.params.initialSolventRatio,
        coatingThickness: state.params.coatingThickness
      })
    });
    const data = await response.json();
    state.parameterId = data.id;
  } catch (err) {
    console.error('保存参数失败:', err);
  }
}

function computeResidualProfile() {
  const sampleDepths = [0, 0.15, 0.3, 0.5, 0.7, 0.85, 1.0];
  return sampleDepths.map(d => {
    const row = Math.min(GRID_SIZE - 1, Math.floor(d * GRID_SIZE));
    let avg = 0;
    for (let j = 0; j < GRID_SIZE; j++) {
      avg += state.solventGrid[row][j];
    }
    return {
      depth: d,
      residual: (avg / GRID_SIZE) / state.params.initialSolventRatio * 100
    };
  });
}

async function saveSnapshot() {
  let avgTemp = 0;
  let avgSolvent = 0;
  let surfaceResidual = 0;
  let middleResidual = 0;
  let bottomResidual = 0;

  for (let i = 0; i < GRID_SIZE; i++) {
    for (let j = 0; j < GRID_SIZE; j++) {
      avgTemp += state.temperatureGrid[i][j];
      avgSolvent += state.solventGrid[i][j];
    }
  }

  for (let j = 0; j < GRID_SIZE; j++) {
    surfaceResidual += state.solventGrid[0][j];
    middleResidual += state.solventGrid[Math.floor(GRID_SIZE / 2)][j];
    bottomResidual += state.solventGrid[GRID_SIZE - 1][j];
  }
  surfaceResidual = (surfaceResidual / GRID_SIZE) / state.params.initialSolventRatio * 100;
  middleResidual = (middleResidual / GRID_SIZE) / state.params.initialSolventRatio * 100;
  bottomResidual = (bottomResidual / GRID_SIZE) / state.params.initialSolventRatio * 100;

  avgTemp /= (GRID_SIZE * GRID_SIZE);
  avgSolvent /= (GRID_SIZE * GRID_SIZE);

  const initial = state.params.initialSolventRatio;
  const evaporationRate = state.currentTime > 0 ? (initial - avgSolvent) / state.currentTime : 0;
  const porosity = (initial - avgSolvent) / initial * 0.6;
  const totalResidual = avgSolvent / initial * 100;

  const residualProfile = computeResidualProfile();

  try {
    await fetch('/api/snapshots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        parameterId: state.parameterId,
        temperature: state.params.temperature,
        solventRatio: avgSolvent,
        evaporationRate: evaporationRate,
        porosity: porosity * 100,
        avgTemperature: avgTemp,
        simulationTime: state.currentTime,
        crustFormed: state.crustFormed,
        crustTime: state.crustTime,
        residualSolventSurface: surfaceResidual,
        residualSolventMiddle: middleResidual,
        residualSolventBottom: bottomResidual,
        totalResidualSolvent: totalResidual,
        initialSolventRatio: initial,
        coatingThickness: state.params.coatingThickness,
        dryingStage: state.dryingStage,
        constantRateDuration: state.constantRateDuration,
        fallingRateStart: state.fallingRateStart,
        residualProfile: residualProfile,
        solventLossHistory: state.solventLossHistory,
        data: {
          temperatureGrid: state.temperatureGrid,
          solventGrid: state.solventGrid,
          params: state.params,
          crustFormed: state.crustFormed,
          crustTime: state.crustTime,
          residualSolventSurface: surfaceResidual,
          residualSolventMiddle: middleResidual,
          residualSolventBottom: bottomResidual,
          totalResidualSolvent: totalResidual,
          dryingStage: state.dryingStage,
          dryingStageDisplay: getStageDisplay(state.dryingStage),
          residualProfile: residualProfile,
          solventLossHistory: state.solventLossHistory
        }
      })
    });
    await loadHistory();
  } catch (err) {
    console.error('保存快照失败:', err);
  }
}

function getStageDisplay(stage) {
  const map = { 'constant_rate': '恒速段', 'falling_rate': '降速段', 'crust_post': '结皮后', 'late_stage': '干燥末期' };
  return map[stage] || '未知';
}

async function loadHistory() {
  try {
    const response = await fetch('/api/snapshots');
    const data = await response.json();

    const historyList = document.getElementById('historyList');
    if (data.length === 0) {
      historyList.innerHTML = '<p class="empty">暂无快照记录</p>';
      return;
    }

    historyList.innerHTML = data.map(snapshot => {
      const crustInfo = snapshot.crustFormed
        ? `<span class="crust-tag crust-formed-tag">结皮 ${snapshot.crustTime.toFixed(1)}s</span>`
        : `<span class="crust-tag crust-none-tag">未结皮</span>`;
      const stageInfo = snapshot.dryingStage
        ? `<span class="stage-tag stage-${snapshot.dryingStage}">${getStageDisplay(snapshot.dryingStage)}</span>`
        : '';
      return `
        <div class="history-item" data-id="${snapshot.id}">
          <div class="time">${new Date(snapshot.created_at).toLocaleString()}</div>
          <div class="params">
            ${snapshot.temperature}°C | 厚度: ${snapshot.coatingThickness}μm | 残留: ${snapshot.totalResidualSolvent ? snapshot.totalResidualSolvent.toFixed(1) : snapshot.solventRatio.toFixed(1)}%
            ${crustInfo}${stageInfo}
          </div>
        </div>
      `;
    }).join('');

    historyList.querySelectorAll('.history-item').forEach(item => {
      item.addEventListener('click', () => {
        const id = parseInt(item.dataset.id);
        const snapshot = data.find(s => s.id === id);
        if (snapshot) {
          loadSnapshot(snapshot);
        }
      });
    });
  } catch (err) {
    console.error('加载历史失败:', err);
  }
}

function loadSnapshot(snapshot) {
  state.temperatureGrid = snapshot.data.temperatureGrid;
  state.solventGrid = snapshot.data.solventGrid;
  state.params = snapshot.data.params;
  state.currentTime = snapshot.simulationTime;
  state.crustFormed = snapshot.data.crustFormed || snapshot.crustFormed || false;
  state.crustTime = snapshot.data.crustTime || snapshot.crustTime || -1;
  state.dryingStage = snapshot.data.dryingStage || snapshot.dryingStage || 'none';
  state.constantRateDuration = snapshot.data.constantRateDuration || snapshot.constantRateDuration || 0;
  state.fallingRateStart = snapshot.data.fallingRateStart || snapshot.fallingRateStart || -1;
  state.solventLossHistory = snapshot.data.solventLossHistory || snapshot.solventLossHistory || [];
  state.prevSurfaceSolvent = 0;

  document.getElementById('temperature').value = state.params.temperature;
  document.getElementById('airSpeed').value = state.params.airSpeed;
  document.getElementById('solventRatio').value = state.params.initialSolventRatio;
  document.getElementById('coatingThickness').value = state.params.coatingThickness;
  document.getElementById('simTime').value = state.params.simTime;
  updateSliderDisplay();

  let avgTemp = 0;
  let avgSolvent = 0;
  for (let i = 0; i < GRID_SIZE; i++) {
    for (let j = 0; j < GRID_SIZE; j++) {
      avgTemp += state.temperatureGrid[i][j];
      avgSolvent += state.solventGrid[i][j];
    }
  }
  avgTemp /= (GRID_SIZE * GRID_SIZE);
  avgSolvent /= (GRID_SIZE * GRID_SIZE);

  const initial = state.params.initialSolventRatio;
  const evapRate = state.currentTime > 0 ? (initial - avgSolvent) / state.currentTime : 0;
  const porosity = (initial - avgSolvent) / initial * 60;

  document.getElementById('evapRate').textContent = (evapRate * 100).toFixed(2);
  document.getElementById('avgTemp').textContent = avgTemp.toFixed(1);
  document.getElementById('solventResidual').textContent = avgSolvent.toFixed(1);
  document.getElementById('porosity').textContent = porosity.toFixed(1);
  document.getElementById('progress').textContent = ((state.currentTime / state.params.simTime) * 100).toFixed(0);

  const surfaceR = snapshot.data.residualSolventSurface || snapshot.residualSolventSurface || 0;
  const middleR = snapshot.data.residualSolventMiddle || snapshot.residualSolventMiddle || 0;
  const bottomR = snapshot.data.residualSolventBottom || snapshot.residualSolventBottom || 0;
  const totalR = snapshot.data.totalResidualSolvent || snapshot.totalResidualSolvent || avgSolvent / initial * 100;

  if (document.getElementById('surfaceResidual')) {
    document.getElementById('surfaceResidual').textContent = surfaceR.toFixed(1);
    document.getElementById('middleResidual').textContent = middleR.toFixed(1);
    document.getElementById('bottomResidual').textContent = bottomR.toFixed(1);
    document.getElementById('totalResidual').textContent = totalR.toFixed(1);
  }

  if (document.getElementById('dryingStage')) {
    const stageDisplayMap = {
      'constant_rate': { text: '恒速段', cls: 'stage-constant' },
      'falling_rate': { text: '降速段', cls: 'stage-falling' },
      'crust_post': { text: '结皮后', cls: 'stage-crust' },
      'late_stage': { text: '干燥末期', cls: 'stage-late' },
      'none': { text: '未开始', cls: 'stage-none' }
    };
    const sd = stageDisplayMap[state.dryingStage] || stageDisplayMap['none'];
    document.getElementById('dryingStage').textContent = sd.text;
    document.getElementById('dryingStage').className = 'stage-badge ' + sd.cls;
  }

  state.isRunning = false;
  state.isPaused = false;
  document.getElementById('startBtn').disabled = false;
  document.getElementById('pauseBtn').disabled = true;
  document.getElementById('startBtn').textContent = '开始模拟';
}

function bindEvents() {
  const sliders = ['temperature', 'airSpeed', 'solventRatio', 'coatingThickness', 'simTime'];
  sliders.forEach(id => {
    document.getElementById(id).addEventListener('input', updateSliderDisplay);
  });

  document.getElementById('startBtn').addEventListener('click', async () => {
    readParams();
    initGrids();
    state.currentTime = 0;
    state.isRunning = true;
    state.isPaused = false;
    document.getElementById('startBtn').disabled = true;
    document.getElementById('pauseBtn').disabled = false;
    document.getElementById('startBtn').textContent = '模拟中...';
    await saveParameters();
  });

  document.getElementById('pauseBtn').addEventListener('click', () => {
    state.isPaused = !state.isPaused;
    document.getElementById('pauseBtn').textContent = state.isPaused ? '继续' : '暂停';
  });

  document.getElementById('snapshotBtn').addEventListener('click', saveSnapshot);

  document.getElementById('resetBtn').addEventListener('click', () => {
    state.isRunning = false;
    state.isPaused = false;
    state.currentTime = 0;
    readParams();
    initGrids();
    updateDataDisplay(0);
    document.getElementById('startBtn').disabled = false;
    document.getElementById('pauseBtn').disabled = true;
    document.getElementById('startBtn').textContent = '开始模拟';
  });

  document.querySelectorAll('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.displayMode = btn.dataset.mode;

      const legend = document.getElementById('tempLegend');
      const legendBar = legend.querySelector('.legend-bar');

      if (state.displayMode === 'temperature') {
        document.getElementById('canvasTitle').textContent = '温度场分布';
        legendBar.className = 'legend-bar temp-bar';
        legend.querySelector('.legend-label:first-child').textContent = '25°C';
        legend.querySelector('.legend-label:last-child').textContent = state.params.temperature + '°C';
      } else if (state.displayMode === 'solvent') {
        document.getElementById('canvasTitle').textContent = '溶剂分布';
        legendBar.className = 'legend-bar solvent-bar';
        legend.querySelector('.legend-label:first-child').textContent = '0%';
        legend.querySelector('.legend-label:last-child').textContent = state.params.initialSolventRatio + '%';
      } else {
        document.getElementById('canvasTitle').textContent = '温度场 + 溶剂分布 (叠加)';
        legendBar.className = 'legend-bar temp-bar';
        legend.querySelector('.legend-label:first-child').textContent = '25°C';
        legend.querySelector('.legend-label:last-child').textContent = state.params.temperature + '°C';
      }
    });
  });
}

initGrids();
bindEvents();
loadHistory();
requestAnimationFrame(animate);

const chartData = {
  evaporation: {
    timePoints: [],
    evaporationRate: [],
    surfaceSolvent: [],
    middleSolvent: [],
    bottomSolvent: []
  },
  temperature: {
    depths: [],
    temperatures: []
  }
};

let evapChart, tempChart;

function initCharts() {
  const evapCtx = document.getElementById('evaporationChart').getContext('2d');
  const tempCtx = document.getElementById('temperatureChart').getContext('2d');

  evapChart = new Chart(evapCtx, {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        {
          label: '蒸发速率 (%/s)',
          data: [],
          borderColor: '#00d4ff',
          backgroundColor: 'rgba(0, 212, 255, 0.1)',
          yAxisID: 'y',
          tension: 0.3,
          fill: false
        },
        {
          label: '表面溶剂 (%)',
          data: [],
          borderColor: '#ff6b6b',
          backgroundColor: 'rgba(255, 107, 107, 0.1)',
          yAxisID: 'y1',
          tension: 0.3,
          fill: false
        },
        {
          label: '中间溶剂 (%)',
          data: [],
          borderColor: '#ffd93d',
          backgroundColor: 'rgba(255, 217, 61, 0.1)',
          yAxisID: 'y1',
          tension: 0.3,
          fill: false
        },
        {
          label: '底部溶剂 (%)',
          data: [],
          borderColor: '#6bcb77',
          backgroundColor: 'rgba(107, 203, 119, 0.1)',
          yAxisID: 'y1',
          tension: 0.3,
          fill: false
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: 'index',
        intersect: false,
      },
      plugins: {
        legend: {
          display: true,
          position: 'top',
          labels: {
            color: '#ccc',
            font: { size: 10 },
            boxWidth: 12
          }
        }
      },
      scales: {
        x: {
          title: { display: true, text: '时间 (s)', color: '#888' },
          ticks: { color: '#888', maxTicksLimit: 8 },
          grid: { color: 'rgba(255,255,255,0.1)' }
        },
        y: {
          type: 'linear',
          display: true,
          position: 'left',
          title: { display: true, text: '蒸发速率 (%/s)', color: '#00d4ff' },
          ticks: { color: '#00d4ff' },
          grid: { color: 'rgba(255,255,255,0.05)' }
        },
        y1: {
          type: 'linear',
          display: true,
          position: 'right',
          title: { display: true, text: '溶剂残留 (%)', color: '#ff6b6b' },
          ticks: { color: '#ff6b6b' },
          grid: { drawOnChartArea: false },
          min: 0,
          max: 100
        }
      }
    }
  });

  tempChart = new Chart(tempCtx, {
    type: 'line',
    data: {
      labels: [],
      datasets: [{
        label: '温度 (°C)',
        data: [],
        borderColor: '#ff6b6b',
        backgroundColor: 'rgba(255, 107, 107, 0.2)',
        tension: 0.3,
        fill: true
      }]
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false }
      },
      scales: {
        x: {
          title: { display: true, text: '温度 (°C)', color: '#888' },
          ticks: { color: '#888' },
          grid: { color: 'rgba(255,255,255,0.1)' },
          min: 20
        },
        y: {
          title: { display: true, text: '涂层深度 (μm)', color: '#888' },
          ticks: { color: '#888' },
          grid: { color: 'rgba(255,255,255,0.1)' }
        }
      }
    }
  });
}

function updateEvaporationChart(currentTime, evapRate, surfaceSolvent, middleSolvent, bottomSolvent) {
  if (!evapChart) return;

  if (chartData.evaporation.timePoints.length === 0 ||
      currentTime - chartData.evaporation.timePoints[chartData.evaporation.timePoints.length - 1] >= 1) {
    chartData.evaporation.timePoints.push(currentTime.toFixed(1));
    chartData.evaporation.evaporationRate.push(evapRate);
    chartData.evaporation.surfaceSolvent.push(surfaceSolvent);
    chartData.evaporation.middleSolvent.push(middleSolvent);
    chartData.evaporation.bottomSolvent.push(bottomSolvent);

    if (chartData.evaporation.timePoints.length > 60) {
      chartData.evaporation.timePoints.shift();
      chartData.evaporation.evaporationRate.shift();
      chartData.evaporation.surfaceSolvent.shift();
      chartData.evaporation.middleSolvent.shift();
      chartData.evaporation.bottomSolvent.shift();
    }

    evapChart.data.labels = chartData.evaporation.timePoints;
    evapChart.data.datasets[0].data = chartData.evaporation.evaporationRate;
    evapChart.data.datasets[1].data = chartData.evaporation.surfaceSolvent;
    evapChart.data.datasets[2].data = chartData.evaporation.middleSolvent;
    evapChart.data.datasets[3].data = chartData.evaporation.bottomSolvent;
    evapChart.update('none');
  }
}

function updateTemperatureChart() {
  if (!tempChart) return;

  const depthPoints = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0];
  const depths = [];
  const temperatures = [];

  for (const d of depthPoints) {
    const row = Math.min(GRID_SIZE - 1, Math.floor(d * GRID_SIZE));
    let tempSum = 0;
    for (let j = 0; j < GRID_SIZE; j++) {
      tempSum += state.temperatureGrid[row][j];
    }
    depths.push((d * state.params.coatingThickness).toFixed(0));
    temperatures.push(tempSum / GRID_SIZE);
  }

  tempChart.data.labels = depths;
  tempChart.data.datasets[0].data = temperatures;
  tempChart.update('none');
}

function resetCharts() {
  chartData.evaporation = {
    timePoints: [],
    evaporationRate: [],
    surfaceSolvent: [],
    middleSolvent: [],
    bottomSolvent: []
  };
  if (evapChart) {
    evapChart.data.labels = [];
    evapChart.data.datasets.forEach(ds => ds.data = []);
    evapChart.update();
  }
}

async function exportData(format) {
  const params = new URLSearchParams({
    temperature: state.params.temperature,
    airSpeed: state.params.airSpeed,
    initialSolventRatio: state.params.initialSolventRatio,
    coatingThickness: state.params.coatingThickness,
    simulationTime: state.params.simTime,
    format
  });

  const response = await fetch(`/api/simulate/curve/export?${params.toString()}`);
  const blob = await response.blob();
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `drying_curve_${Date.now()}.${format}`;
  a.click();
  window.URL.revokeObjectURL(url);
}

document.addEventListener('DOMContentLoaded', () => {
  initCharts();

  const originalUpdateDataDisplay = updateDataDisplay;
  window.updateDataDisplay = function(evapRate) {
    originalUpdateDataDisplay(evapRate);

    if (state.isRunning && !state.isPaused) {
      let surfaceResidual = 0, middleResidual = 0, bottomResidual = 0;
      for (let j = 0; j < GRID_SIZE; j++) {
        surfaceResidual += state.solventGrid[0][j];
        middleResidual += state.solventGrid[Math.floor(GRID_SIZE / 2)][j];
        bottomResidual += state.solventGrid[GRID_SIZE - 1][j];
      }
      surfaceResidual = (surfaceResidual / GRID_SIZE) / state.params.initialSolventRatio * 100;
      middleResidual = (middleResidual / GRID_SIZE) / state.params.initialSolventRatio * 100;
      bottomResidual = (bottomResidual / GRID_SIZE) / state.params.initialSolventRatio * 100;

      updateEvaporationChart(state.currentTime, evapRate * 100, surfaceResidual, middleResidual, bottomResidual);
      updateTemperatureChart();
    }
  };

  const originalReset = document.getElementById('resetBtn').onclick;
  document.getElementById('resetBtn').addEventListener('click', resetCharts);

  const originalStart = document.getElementById('startBtn').onclick;
  document.getElementById('startBtn').addEventListener('click', resetCharts);

  document.getElementById('exportJsonBtn').addEventListener('click', () => exportData('json'));
  document.getElementById('exportCsvBtn').addEventListener('click', () => exportData('csv'));
});
