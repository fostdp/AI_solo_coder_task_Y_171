const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const cors = require('cors');

const app = express();
const PORT = 3001;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const db = new sqlite3.Database('./drying_simulator.db', (err) => {
  if (err) {
    console.error('数据库连接失败:', err.message);
  } else {
    console.log('已连接到SQLite数据库');
    initDatabase();
  }
});

function initDatabase() {
  db.run(`CREATE TABLE IF NOT EXISTS drying_parameters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    temperature REAL NOT NULL,
    airSpeed REAL NOT NULL,
    initialSolventRatio REAL NOT NULL,
    coatingThickness REAL NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS quality_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parameter_id INTEGER,
    temperature REAL NOT NULL,
    solventRatio REAL NOT NULL,
    evaporationRate REAL NOT NULL,
    porosity REAL NOT NULL,
    avgTemperature REAL NOT NULL,
    simulationTime REAL NOT NULL,
    crustFormed INTEGER DEFAULT 0,
    crustTime REAL DEFAULT -1,
    residualSolventSurface REAL DEFAULT 0,
    residualSolventMiddle REAL DEFAULT 0,
    residualSolventBottom REAL DEFAULT 0,
    totalResidualSolvent REAL DEFAULT 0,
    initialSolventRatio REAL DEFAULT 0,
    coatingThickness REAL DEFAULT 0,
    dryingStage TEXT DEFAULT 'none',
    constantRateDuration REAL DEFAULT 0,
    fallingRateStart REAL DEFAULT 0,
    residualProfile TEXT DEFAULT '[]',
    solventLossHistory TEXT DEFAULT '[]',
    data TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (parameter_id) REFERENCES drying_parameters(id)
  )`);

  db.all(`PRAGMA table_info(quality_snapshots)`, [], function(err, rows) {
    if (err || !rows || rows.length === 0) return;
    const columns = rows.map(r => r.name);
    const migrations = [
      { col: 'crustFormed', type: 'INTEGER DEFAULT 0' },
      { col: 'crustTime', type: 'REAL DEFAULT -1' },
      { col: 'residualSolventSurface', type: 'REAL DEFAULT 0' },
      { col: 'residualSolventMiddle', type: 'REAL DEFAULT 0' },
      { col: 'residualSolventBottom', type: 'REAL DEFAULT 0' },
      { col: 'totalResidualSolvent', type: 'REAL DEFAULT 0' },
      { col: 'initialSolventRatio', type: 'REAL DEFAULT 0' },
      { col: 'coatingThickness', type: 'REAL DEFAULT 0' },
      { col: 'dryingStage', type: 'TEXT DEFAULT \'none\'' },
      { col: 'constantRateDuration', type: 'REAL DEFAULT 0' },
      { col: 'fallingRateStart', type: 'REAL DEFAULT 0' },
      { col: 'residualProfile', type: 'TEXT DEFAULT \'[]\'' },
      { col: 'solventLossHistory', type: 'TEXT DEFAULT \'[]\'' }
    ];
    migrations.forEach(m => {
      if (!columns.includes(m.col)) {
        db.run(`ALTER TABLE quality_snapshots ADD COLUMN ${m.col} ${m.type}`, (alterErr) => {
          if (alterErr) console.log(`列 ${m.col} 添加可能已存在: ${alterErr.message}`);
        });
      }
    });
  });
}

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

  classifyStage(params, state, currentTime) {
    const { initialSolventRatio, coatingThickness } = params;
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

function createDryingState(gridSize, initialSolventRatio) {
  const solventGrid = [];
  const tempGrid = [];
  for (let i = 0; i < gridSize; i++) {
    solventGrid[i] = [];
    tempGrid[i] = [];
    for (let j = 0; j < gridSize; j++) {
      solventGrid[i][j] = initialSolventRatio;
      tempGrid[i][j] = 25;
    }
  }
  return {
    solventGrid,
    tempGrid,
    crustFormed: false,
    crustTime: -1,
    prevSurfaceSolvent: initialSolventRatio,
    dt: 0.1,
    constantRateDuration: 0,
    fallingRateStart: -1,
    solventLossHistory: []
  };
}

function runDryingStep(state, params, currentSimTime) {
  const gridSize = state.solventGrid.length;
  const dt = 0.1;
  state.dt = dt;

  const surfaceAvgBefore = state.prevSurfaceSolvent;

  let totalEvapThisStep = 0;

  const crustResistance = state.crustFormed ? 0.25 : 1.0;

  for (let i = 0; i < gridSize; i++) {
    for (let j = 0; j < gridSize; j++) {
      const distFromSurface = i / gridSize;

      const heatDelta = DryingDynamics.HeatTransfer.compute(params, state.tempGrid[i][j], distFromSurface);
      state.tempGrid[i][j] += heatDelta * dt * 10;

      if (state.solventGrid[i][j] > 0) {
        const diffusionFactor = DryingDynamics.Diffusion.compute(params, distFromSurface);
        const evapRate = DryingDynamics.MassTransfer.compute(
          params, state.tempGrid[i][j], distFromSurface, diffusionFactor, crustResistance
        );
        const actualEvap = Math.min(evapRate * 0.5 * dt, state.solventGrid[i][j]);
        state.solventGrid[i][j] -= actualEvap;
        totalEvapThisStep += actualEvap;
      }
    }
  }

  let surfaceAvgAfter = 0;
  for (let j = 0; j < gridSize; j++) {
    surfaceAvgAfter += state.solventGrid[0][j];
  }
  surfaceAvgAfter /= gridSize;

  state.prevSurfaceSolvent = surfaceAvgAfter;

  const crustResult = DryingDynamics.CrustFormation.detect(params, state, currentSimTime, surfaceAvgBefore, surfaceAvgAfter);
  if (crustResult.crustFormed && !state.crustFormed) {
    state.crustFormed = true;
    state.crustTime = currentSimTime;
  }

  const stageResult = DryingDynamics.classifyStage(params, state, currentSimTime);
  if (stageResult.stage === 'constant_rate') {
    state.constantRateDuration += dt;
  }
  if (stageResult.stage === 'falling_rate' && state.fallingRateStart < 0) {
    state.fallingRateStart = currentSimTime;
  }

  if (state.solventLossHistory.length < 100) {
    state.solventLossHistory.push({
      t: currentSimTime,
      loss: totalEvapThisStep,
      stage: stageResult.stage
    });
  }

  return { stageResult, totalEvapThisStep, surfaceAvgAfter };
}

function buildDryingResult(state, params, totalEvaporation, simulationTime) {
  const gridSize = state.solventGrid.length;

  let avgTemp = 0;
  let avgSolvent = 0;
  let surfaceSolvent = 0;
  let middleSolvent = 0;
  let bottomSolvent = 0;

  for (let j = 0; j < gridSize; j++) {
    surfaceSolvent += state.solventGrid[0][j];
    middleSolvent += state.solventGrid[Math.floor(gridSize / 2)][j];
    bottomSolvent += state.solventGrid[gridSize - 1][j];
  }
  surfaceSolvent = (surfaceSolvent / gridSize) / params.initialSolventRatio * 100;
  middleSolvent = (middleSolvent / gridSize) / params.initialSolventRatio * 100;
  bottomSolvent = (bottomSolvent / gridSize) / params.initialSolventRatio * 100;

  for (let i = 0; i < gridSize; i++) {
    for (let j = 0; j < gridSize; j++) {
      avgTemp += state.tempGrid[i][j];
      avgSolvent += state.solventGrid[i][j];
    }
  }
  avgTemp /= (gridSize * gridSize);
  avgSolvent /= (gridSize * gridSize);

  const finalPorosity = (params.initialSolventRatio - avgSolvent) / params.initialSolventRatio * 0.6;
  const totalResidual = avgSolvent / params.initialSolventRatio * 100;

  const sampleDepths = [0, 0.15, 0.3, 0.5, 0.7, 0.85, 1.0];
  const residualProfile = sampleDepths.map(d => {
    const row = Math.min(gridSize - 1, Math.floor(d * gridSize));
    let avg = 0;
    for (let j = 0; j < gridSize; j++) {
      avg += state.solventGrid[row][j];
    }
    return {
      depth: d,
      residual: (avg / gridSize) / params.initialSolventRatio * 100
    };
  });

  const stageResult = DryingDynamics.classifyStage(params, state, simulationTime);

  const thicknessFactor = params.coatingThickness / 150;
  const diffusionFactor = 1.0 / (1.0 + thicknessFactor * 2.0);

  return {
    temperatureGrid: state.tempGrid,
    solventGrid: state.solventGrid,
    evaporationRate: totalEvaporation / Math.max(0.01, simulationTime),
    avgTemperature: avgTemp,
    finalSolventRatio: avgSolvent,
    porosity: Math.max(0, Math.min(1, finalPorosity)),
    crustFormed: state.crustFormed,
    crustTime: state.crustTime,
    residualSolventSurface: surfaceSolvent,
    residualSolventMiddle: middleSolvent,
    residualSolventBottom: bottomSolvent,
    totalResidualSolvent: totalResidual,
    diffusionFactor: diffusionFactor,
    thicknessFactor: thicknessFactor,
    dryingStage: stageResult.stage,
    dryingStageDisplay: stageResult.display,
    constantRateDuration: state.constantRateDuration,
    fallingRateStart: state.fallingRateStart,
    residualProfile: residualProfile,
    solventLossHistory: state.solventLossHistory
  };
}

app.post('/api/parameters', (req, res) => {
  const { temperature, airSpeed, initialSolventRatio, coatingThickness } = req.body;
  const sql = `INSERT INTO drying_parameters (temperature, airSpeed, initialSolventRatio, coatingThickness)
             VALUES (?, ?, ?, ?)`;
  db.run(sql, [temperature, airSpeed, initialSolventRatio, coatingThickness], function(err) {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json({ id: this.lastID, temperature, airSpeed, initialSolventRatio, coatingThickness });
  });
});

app.get('/api/parameters', (req, res) => {
  db.all(`SELECT * FROM drying_parameters ORDER BY created_at DESC LIMIT 10`, [], (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json(rows);
  });
});

app.post('/api/snapshots', (req, res) => {
  const body = req.body;
  
  const sql = `INSERT INTO quality_snapshots 
               (parameter_id, temperature, solventRatio, evaporationRate, porosity, avgTemperature, 
                simulationTime, crustFormed, crustTime, residualSolventSurface, residualSolventMiddle,
                residualSolventBottom, totalResidualSolvent, initialSolventRatio, coatingThickness,
                dryingStage, constantRateDuration, fallingRateStart, residualProfile, solventLossHistory, data)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  
  db.run(sql, [
    body.parameterId, body.temperature, body.solventRatio, body.evaporationRate, body.porosity, body.avgTemperature,
    body.simulationTime, body.crustFormed ? 1 : 0, body.crustTime || -1,
    body.residualSolventSurface || 0, body.residualSolventMiddle || 0,
    body.residualSolventBottom || 0, body.totalResidualSolvent || 0,
    body.initialSolventRatio || 0, body.coatingThickness || 0,
    body.dryingStage || 'none', body.constantRateDuration || 0, body.fallingRateStart || -1,
    JSON.stringify(body.residualProfile || []),
    JSON.stringify(body.solventLossHistory || []),
    JSON.stringify(body.data)
  ], function(err) {
    if (err) {
      console.error('保存快照失败:', err.message);
      res.status(500).json({ error: err.message });
      return;
    }
    res.json({ id: this.lastID });
  });
});

function deserializeSnapshot(row) {
  return {
    id: row.id,
    parameter_id: row.parameter_id,
    temperature: row.temperature,
    solventRatio: row.solvent_ratio,
    evaporationRate: row.evaporation_rate,
    porosity: row.porosity,
    avgTemperature: row.avg_temperature,
    simulationTime: row.simulation_time,
    crustFormed: row.crustFormed === 1,
    crustTime: row.crustTime,
    residualSolventSurface: row.residualSolventSurface,
    residualSolventMiddle: row.residualSolventMiddle,
    residualSolventBottom: row.residualSolventBottom,
    totalResidualSolvent: row.totalResidualSolvent,
    initialSolventRatio: row.initialSolventRatio,
    coatingThickness: row.coatingThickness,
    dryingStage: row.dryingStage || 'none',
    constantRateDuration: row.constantRateDuration || 0,
    fallingRateStart: row.fallingRateStart || -1,
    residualProfile: row.residualProfile ? JSON.parse(row.residualProfile) : [],
    solventLossHistory: row.solventLossHistory ? JSON.parse(row.solventLossHistory) : [],
    created_at: row.created_at,
    data: row.data ? JSON.parse(row.data) : null
  };
}

app.get('/api/snapshots', (req, res) => {
  db.all(`SELECT * FROM quality_snapshots ORDER BY created_at DESC LIMIT 20`, [], (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json(rows.map(deserializeSnapshot));
  });
});

app.get('/api/snapshots/:id', (req, res) => {
  db.get(`SELECT * FROM quality_snapshots WHERE id = ?`, [req.params.id], (err, row) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    if (!row) {
      res.status(404).json({ error: '快照未找到' });
      return;
    }
    res.json(deserializeSnapshot(row));
  });
});

app.post('/api/simulate', (req, res) => {
  const { temperature, airSpeed, initialSolventRatio, coatingThickness, simulationTime } = req.body;
  
  const gridSize = 50;
  const timeSteps = Math.floor(simulationTime * 10);
  const state = createDryingState(gridSize, initialSolventRatio);
  const params = { temperature, airSpeed, initialSolventRatio, coatingThickness };
  
  let totalEvaporation = 0;
  
  for (let t = 0; t < timeSteps; t++) {
    const currentSimTime = t / 10;
    const stepResult = runDryingStep(state, params, currentSimTime);
    totalEvaporation += stepResult.totalEvapThisStep;
  }
  
  const result = buildDryingResult(state, params, totalEvaporation, simulationTime);
  res.json(result);
});

app.get('/api/dynamics/info', (req, res) => {
  res.json({
    modules: ['HeatTransfer', 'MassTransfer', 'Diffusion', 'CrustFormation'],
    crustCriteria: 'solvent-related',
    description: '统一干燥动力学框架：传热-传质-扩散-结皮四模块',
    stages: ['constant_rate', 'falling_rate', 'crust_post', 'late_stage']
  });
});

app.post('/api/simulate/curve', (req, res) => {
  const { temperature, airSpeed, initialSolventRatio, coatingThickness, simulationTime, sampleInterval = 1 } = req.body;
  
  const gridSize = 50;
  const dt = 0.1;
  const timeSteps = Math.floor(simulationTime / dt);
  const state = createDryingState(gridSize, initialSolventRatio);
  const params = { temperature, airSpeed, initialSolventRatio, coatingThickness };
  
  let totalEvaporation = 0;
  const curveData = {
    timePoints: [],
    evaporationRate: [],
    avgTemperature: [],
    surfaceSolvent: [],
    middleSolvent: [],
    bottomSolvent: [],
    totalResidual: [],
    dryingStage: [],
    crustFormed: []
  };
  
  for (let t = 0; t < timeSteps; t++) {
    const currentSimTime = t * dt;
    const stepResult = runDryingStep(state, params, currentSimTime);
    totalEvaporation += stepResult.totalEvapThisStep;
    
    if (t % Math.floor(sampleInterval / dt) === 0 || t === timeSteps - 1) {
      const gridSize = state.solventGrid.length;
      
      let surfaceAvg = 0, middleAvg = 0, bottomAvg = 0, tempSum = 0, solventSum = 0;
      for (let j = 0; j < gridSize; j++) {
        surfaceAvg += state.solventGrid[0][j];
        middleAvg += state.solventGrid[Math.floor(gridSize / 2)][j];
        bottomAvg += state.solventGrid[gridSize - 1][j];
      }
      for (let i = 0; i < gridSize; i++) {
        for (let j = 0; j < gridSize; j++) {
          tempSum += state.tempGrid[i][j];
          solventSum += state.solventGrid[i][j];
        }
      }
      
      curveData.timePoints.push(currentSimTime);
      curveData.evaporationRate.push(stepResult.totalEvapThisStep / dt / initialSolventRatio * 100);
      curveData.avgTemperature.push(tempSum / (gridSize * gridSize));
      curveData.surfaceSolvent.push((surfaceAvg / gridSize) / initialSolventRatio * 100);
      curveData.middleSolvent.push((middleAvg / gridSize) / initialSolventRatio * 100);
      curveData.bottomSolvent.push((bottomAvg / gridSize) / initialSolventRatio * 100);
      curveData.totalResidual.push((solventSum / (gridSize * gridSize)) / initialSolventRatio * 100);
      curveData.dryingStage.push(stepResult.stageResult.stage);
      curveData.crustFormed.push(state.crustFormed);
    }
  }
  
  const result = buildDryingResult(state, params, totalEvaporation, simulationTime);
  
  res.json({
    ...result,
    curveData,
    metadata: {
      temperature,
      airSpeed,
      initialSolventRatio,
      coatingThickness,
      simulationTime,
      sampleInterval
    }
  });
});

app.get('/api/simulate/curve/export', (req, res) => {
  const { temperature = 100, airSpeed = 2, initialSolventRatio = 40, coatingThickness = 150, simulationTime = 60, format = 'json' } = req.query;
  
  const params = {
    temperature: parseFloat(temperature),
    airSpeed: parseFloat(airSpeed),
    initialSolventRatio: parseFloat(initialSolventRatio),
    coatingThickness: parseFloat(coatingThickness)
  };
  
  const gridSize = 50;
  const dt = 0.1;
  const timeSteps = Math.floor(parseFloat(simulationTime) / dt);
  const state = createDryingState(gridSize, params.initialSolventRatio);
  
  let totalEvaporation = 0;
  const exportData = [];
  
  for (let t = 0; t < timeSteps; t++) {
    const currentSimTime = t * dt;
    const stepResult = runDryingStep(state, params, currentSimTime);
    totalEvaporation += stepResult.totalEvapThisStep;
    
    if (t % 10 === 0 || t === timeSteps - 1) {
      const gridSize = state.solventGrid.length;
      let surfaceAvg = 0, middleAvg = 0, bottomAvg = 0, tempSum = 0, solventSum = 0;
      for (let j = 0; j < gridSize; j++) {
        surfaceAvg += state.solventGrid[0][j];
        middleAvg += state.solventGrid[Math.floor(gridSize / 2)][j];
        bottomAvg += state.solventGrid[gridSize - 1][j];
      }
      for (let i = 0; i < gridSize; i++) {
        for (let j = 0; j < gridSize; j++) {
          tempSum += state.tempGrid[i][j];
          solventSum += state.solventGrid[i][j];
        }
      }
      
      exportData.push({
        time: currentSimTime.toFixed(1),
        evaporationRate: ((stepResult.totalEvapThisStep / dt / params.initialSolventRatio * 100)).toFixed(4),
        avgTemperature: (tempSum / (gridSize * gridSize)).toFixed(2),
        surfaceSolvent: ((surfaceAvg / gridSize) / params.initialSolventRatio * 100).toFixed(2),
        middleSolvent: ((middleAvg / gridSize) / params.initialSolventRatio * 100).toFixed(2),
        bottomSolvent: ((bottomAvg / gridSize) / params.initialSolventRatio * 100).toFixed(2),
        totalResidual: ((solventSum / (gridSize * gridSize)) / params.initialSolventRatio * 100).toFixed(2),
        dryingStage: stepResult.stageResult.display,
        crustFormed: state.crustFormed
      });
    }
  }
  
  if (format === 'csv') {
    const headers = Object.keys(exportData[0]).join(',');
    const rows = exportData.map(row => Object.values(row).join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="drying_curve_${Date.now()}.csv"`);
    res.send([headers, ...rows].join('\n'));
  } else {
    res.setHeader('Content-Type', 'application/json');
    res.json({
      metadata: params,
      simulationTime: parseFloat(simulationTime),
      data: exportData
    });
  }
});

app.post('/api/batch/compare', (req, res) => {
  const { batches } = req.body;
  
  if (!batches || batches.length < 2) {
    res.status(400).json({ error: '至少需要2个批次进行对比' });
    return;
  }
  
  const results = [];
  
  for (const batch of batches) {
    const { temperature, airSpeed, initialSolventRatio, coatingThickness, simulationTime = 30, name } = batch;
    
    const gridSize = 50;
    const dt = 0.1;
    const timeSteps = Math.floor(simulationTime / dt);
    const state = createDryingState(gridSize, initialSolventRatio);
    const params = { temperature, airSpeed, initialSolventRatio, coatingThickness };
    
    let totalEvaporation = 0;
    const keyMetrics = {
      timeToCrust: -1,
      timeToFallingRate: -1,
      timeToLateStage: -1,
      avgEvaporationRate: 0,
      finalResidual: 0,
      crustFormed: false,
      constantRateDuration: 0
    };
    
    for (let t = 0; t < timeSteps; t++) {
      const currentSimTime = t * dt;
      const stepResult = runDryingStep(state, params, currentSimTime);
      totalEvaporation += stepResult.totalEvapThisStep;
      
      if (state.crustFormed && keyMetrics.timeToCrust < 0) {
        keyMetrics.timeToCrust = currentSimTime;
        keyMetrics.crustFormed = true;
      }
      if (stepResult.stageResult.stage === 'falling_rate' && keyMetrics.timeToFallingRate < 0) {
        keyMetrics.timeToFallingRate = currentSimTime;
      }
      if (stepResult.stageResult.stage === 'late_stage' && keyMetrics.timeToLateStage < 0) {
        keyMetrics.timeToLateStage = currentSimTime;
      }
      if (stepResult.stageResult.stage === 'constant_rate') {
        keyMetrics.constantRateDuration += dt;
      }
    }
    
    const result = buildDryingResult(state, params, totalEvaporation, simulationTime);
    keyMetrics.avgEvaporationRate = totalEvaporation / Math.max(0.01, simulationTime) / initialSolventRatio * 100;
    keyMetrics.finalResidual = result.totalResidualSolvent;
    
    results.push({
      name: name || `批次${results.length + 1}`,
      params: { temperature, airSpeed, initialSolventRatio, coatingThickness },
      metrics: keyMetrics,
      finalResult: {
        totalResidual: result.totalResidualSolvent,
        surfaceResidual: result.residualSolventSurface,
        middleResidual: result.residualSolventMiddle,
        bottomResidual: result.residualSolventBottom,
        avgTemperature: result.avgTemperature,
        crustFormed: result.crustFormed,
        crustTime: result.crustTime,
        dryingStage: result.dryingStage,
        dryingStageDisplay: result.dryingStageDisplay,
        residualProfile: result.residualProfile
      }
    });
  }
  
  const comparison = {
    totalBatches: results.length,
    summary: {
      fastestCrust: results.filter(r => r.metrics.crustFormed).sort((a, b) => a.metrics.timeToCrust - b.metrics.timeToCrust)[0]?.name,
      highestEvaporation: results.sort((a, b) => b.metrics.avgEvaporationRate - a.metrics.avgEvaporationRate)[0]?.name,
      lowestResidual: results.sort((a, b) => a.finalResult.totalResidual - b.finalResult.totalResidual)[0]?.name,
      longestConstantRate: results.sort((a, b) => b.metrics.constantRateDuration - a.metrics.constantRateDuration)[0]?.name
    },
    batches: results
  };
  
  res.json(comparison);
});

app.get('/api/temperature/profile', (req, res) => {
  const { temperature = 100, airSpeed = 2, initialSolventRatio = 40, coatingThickness = 150, simulationTime = 30 } = req.query;
  
  const params = {
    temperature: parseFloat(temperature),
    airSpeed: parseFloat(airSpeed),
    initialSolventRatio: parseFloat(initialSolventRatio),
    coatingThickness: parseFloat(coatingThickness)
  };
  
  const gridSize = 50;
  const dt = 0.1;
  const timeSteps = Math.floor(parseFloat(simulationTime) / dt);
  const state = createDryingState(gridSize, params.initialSolventRatio);
  
  for (let t = 0; t < timeSteps; t++) {
    const currentSimTime = t * dt;
    runDryingStep(state, params, currentSimTime);
  }
  
  const depthPoints = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0];
  const temperatureProfile = depthPoints.map(d => {
    const row = Math.min(gridSize - 1, Math.floor(d * gridSize));
    let tempSum = 0;
    for (let j = 0; j < gridSize; j++) {
      tempSum += state.tempGrid[row][j];
    }
    return {
      depth: d,
      depthMicrometers: d * params.coatingThickness,
      temperature: tempSum / gridSize
    };
  });
  
  const solventProfile = depthPoints.map(d => {
    const row = Math.min(gridSize - 1, Math.floor(d * gridSize));
    let solventSum = 0;
    for (let j = 0; j < gridSize; j++) {
      solventSum += state.solventGrid[row][j];
    }
    return {
      depth: d,
      depthMicrometers: d * params.coatingThickness,
      residualSolvent: (solventSum / gridSize) / params.initialSolventRatio * 100
    };
  });
  
  res.json({
    params,
    simulationTime: parseFloat(simulationTime),
    temperatureProfile,
    solventProfile,
    crustFormed: state.crustFormed,
    crustTime: state.crustTime
  });
});

app.listen(PORT, () => {
  console.log(`服务器运行在 http://localhost:${PORT}`);
  console.log(`干燥动力学框架已加载: HeatTransfer | MassTransfer | Diffusion | CrustFormation`);
});
