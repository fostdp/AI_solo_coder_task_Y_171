const http = require('http');

const API_BASE = 'http://localhost:3001';

function httpRequest(url, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port,
      path: urlObj.pathname,
      method: method,
      headers: { 'Content-Type': 'application/json' }
    };
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { resolve(data); }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function simulate(params) {
  return httpRequest(`${API_BASE}/api/simulate`, 'POST', params);
}

async function getDynamicsInfo() {
  return httpRequest(`${API_BASE}/api/dynamics/info`, 'GET');
}

async function saveParameter(params) {
  return httpRequest(`${API_BASE}/api/parameters`, 'POST', params);
}

async function saveSnapshot(snapshotData) {
  return httpRequest(`${API_BASE}/api/snapshots`, 'POST', snapshotData);
}

async function getSnapshots() {
  return httpRequest(`${API_BASE}/api/snapshots`, 'GET');
}

async function getSnapshotById(id) {
  return httpRequest(`${API_BASE}/api/snapshots/${id}`, 'GET');
}

let testResults = { passed: 0, failed: 0, assertions: [], failures: [] };

function assert(condition, testName, expected, actual) {
  const result = { name: testName, passed: condition, expected, actual };
  if (condition) {
    testResults.passed++;
    testResults.assertions.push({ ...result, status: 'PASS' });
  } else {
    testResults.failed++;
    testResults.assertions.push({ ...result, status: 'FAIL' });
    testResults.failures.push({ test: testName, expected, actual });
  }
  return condition;
}

async function test0_FrameworkInfo() {
  console.log('\n┌─────────────────────────────────────────────────────────────┐');
  console.log('│  测试0: 干燥动力学框架信息验证                                │');
  console.log('└─────────────────────────────────────────────────────────────┘');

  const info = await getDynamicsInfo();
  console.log('  框架信息:', JSON.stringify(info));

  assert(info.modules.length === 4, '框架应包含4个模块', '4个模块', `${info.modules.length}个: ${info.modules.join(', ')}`);
  assert(info.modules.includes('HeatTransfer'), '应包含HeatTransfer模块', 'HeatTransfer', info.modules.join(','));
  assert(info.modules.includes('MassTransfer'), '应包含MassTransfer模块', 'MassTransfer', info.modules.join(','));
  assert(info.modules.includes('Diffusion'), '应包含Diffusion模块', 'Diffusion', info.modules.join(','));
  assert(info.modules.includes('CrustFormation'), '应包含CrustFormation模块', 'CrustFormation', info.modules.join(','));
  assert(info.crustCriteria === 'solvent-related', '结皮判据应为溶剂相关', 'solvent-related', info.crustCriteria);
  assert(Array.isArray(info.stages) && info.stages.length >= 3, '应包含至少3个干燥阶段', '>=3个阶段', `${info.stages.length}个: ${info.stages.join(', ')}`);
}

async function test1_ThicknessVsDryingTime() {
  console.log('\n┌─────────────────────────────────────────────────────────────┐');
  console.log('│  测试1: 涂层厚度 vs 干燥时间 (扩散模块验证)                   │');
  console.log('└─────────────────────────────────────────────────────────────┘');

  const thicknesses = [50, 100, 150, 200];
  const results = [];

  for (const thickness of thicknesses) {
    const result = await simulate({
      temperature: 100, airSpeed: 2,
      initialSolventRatio: 40, coatingThickness: thickness,
      simulationTime: 30
    });
    results.push({
      thickness,
      totalEvap: result.evaporationRate * 30,
      finalResidual: result.totalResidualSolvent,
      diffusionFactor: result.diffusionFactor,
      thicknessFactor: result.thicknessFactor,
      dryingStage: result.dryingStage
    });
    console.log(`  厚度 ${thickness}μm: 扩散因子=${result.diffusionFactor.toFixed(3)}, 残留=${result.totalResidualSolvent.toFixed(2)}%, 阶段=${result.dryingStage}`);
  }

  for (let i = 0; i < results.length - 1; i++) {
    const thinner = results[i], thicker = results[i + 1];
    assert(thicker.finalResidual > thinner.finalResidual,
      `厚度 ${thinner.thickness}→${thicker.thickness}μm: 残留应增加`,
      `${thinner.finalResidual.toFixed(2)}% < ${thicker.finalResidual.toFixed(2)}%`,
      `${thinner.finalResidual.toFixed(2)}% vs ${thicker.finalResidual.toFixed(2)}%`);
  }

  const residualDiff = results[results.length - 1].finalResidual - results[0].finalResidual;
  assert(residualDiff > 0.2, '200μm与50μm残余溶剂差值应 > 0.2%',
    '差值 > 0.2%', `差值 ${residualDiff.toFixed(3)}%`);

  for (let i = 0; i < results.length - 1; i++) {
    assert(results[i].diffusionFactor > results[i + 1].diffusionFactor,
      `厚度增加时扩散因子应递减 (${results[i].thickness}→${results[i+1].thickness})`,
      `${results[i].diffusionFactor.toFixed(3)} > ${results[i+1].diffusionFactor.toFixed(3)}`,
      `${results[i].diffusionFactor.toFixed(3)} vs ${results[i+1].diffusionFactor.toFixed(3)}`);
  }
}

async function test2_WindSpeedVsEvaporationRate() {
  console.log('\n┌─────────────────────────────────────────────────────────────┐');
  console.log('│  测试2: 风速 vs 蒸发速率 (传质模块验证)                       │');
  console.log('└─────────────────────────────────────────────────────────────┘');

  const windSpeeds = [0.5, 1, 2, 3];
  const results = [];

  for (const speed of windSpeeds) {
    const result = await simulate({
      temperature: 70, airSpeed: speed,
      initialSolventRatio: 40, coatingThickness: 150,
      simulationTime: 3
    });
    results.push({
      speed,
      evapRate: result.evaporationRate,
      avgTemp: result.avgTemperature,
      dryingStage: result.dryingStage
    });
    console.log(`  风速 ${speed}m/s: 蒸发速率=${(result.evaporationRate * 100).toFixed(3)}%/s, 温度=${result.avgTemperature.toFixed(1)}°C, 阶段=${result.dryingStage}`);
  }

  for (let i = 0; i < results.length - 1; i++) {
    assert(results[i + 1].evapRate > results[i].evapRate,
      `风速 ${results[i].speed}→${results[i+1].speed}m/s: 蒸发速率应增加`,
      `${results[i].speed}m/s < ${results[i+1].speed}m/s`,
      `${(results[i].evapRate*100).toFixed(3)} vs ${(results[i+1].evapRate*100).toFixed(3)}%/s`);
  }

  const rateIncrease = ((results[results.length - 1].evapRate - results[0].evapRate) / results[0].evapRate * 100);
  assert(rateIncrease > 30, '风速0.5→3m/s时蒸发速率增幅应 > 30%',
    '增幅 > 30%', `增幅 ${rateIncrease.toFixed(1)}%`);

  assert(results[results.length - 1].avgTemp > results[0].avgTemp,
    '高风速下平均温度应更高',
    `${results[0].avgTemp.toFixed(1)}°C < ${results[results.length-1].avgTemp.toFixed(1)}°C`,
    `${results[0].avgTemp.toFixed(1)}°C vs ${results[results.length-1].avgTemp.toFixed(1)}°C`);
}

async function test3_CrustFormation() {
  console.log('\n┌─────────────────────────────────────────────────────────────┐');
  console.log('│  测试3: 溶剂相关结皮判据验证 (结皮模块)                       │');
  console.log('└─────────────────────────────────────────────────────────────┘');

  const highWindResult = await simulate({
    temperature: 120, airSpeed: 4,
    initialSolventRatio: 40, coatingThickness: 150,
    simulationTime: 30
  });

  const lowWindResult = await simulate({
    temperature: 80, airSpeed: 0.5,
    initialSolventRatio: 40, coatingThickness: 150,
    simulationTime: 30
  });

  console.log(`  高风速(4m/s,120°C): crustFormed=${highWindResult.crustFormed}, crustTime=${highWindResult.crustTime.toFixed(1)}s`);
  console.log(`  低风速(0.5m/s,80°C): crustFormed=${lowWindResult.crustFormed}, crustTime=${lowWindResult.crustTime}s`);

  assert(highWindResult.crustFormed === true,
    '高风速+高温下应形成结皮', 'crustFormed=true',
    `crustFormed=${highWindResult.crustFormed}`);

  assert(highWindResult.crustTime > 0 && highWindResult.crustTime < 30,
    '高风速下结皮时间应在0-30s之间',
    '0 < crustTime < 30',
    `crustTime=${highWindResult.crustTime.toFixed(1)}s`);

  assert(highWindResult.residualSolventBottom > highWindResult.residualSolventSurface,
    '结皮后底部残留应高于表面',
    '底部 > 表面',
    `底部=${highWindResult.residualSolventBottom.toFixed(1)}% vs 表面=${highWindResult.residualSolventSurface.toFixed(1)}%`);

  assert(highWindResult.dryingStage === 'crust_post',
    '高风速模拟结束后应处于结皮后阶段',
    'dryingStage=crust_post',
    `dryingStage=${highWindResult.dryingStage}`);

  assert(typeof lowWindResult.crustFormed === 'boolean',
    '结皮状态应为布尔类型', 'boolean', typeof lowWindResult.crustFormed);
}

async function test4_SnapshotResidualData() {
  console.log('\n┌─────────────────────────────────────────────────────────────┐');
  console.log('│  测试4: 残余溶剂结构化数据完整性                              │');
  console.log('└─────────────────────────────────────────────────────────────┘');

  const simResult = await simulate({
    temperature: 100, airSpeed: 3,
    initialSolventRatio: 40, coatingThickness: 150,
    simulationTime: 20
  });

  const paramResult = await saveParameter({
    temperature: 100, airSpeed: 3,
    initialSolventRatio: 40, coatingThickness: 150
  });

  const snapshotData = {
    parameterId: paramResult.id,
    temperature: 100,
    solventRatio: simResult.totalResidualSolvent,
    evaporationRate: simResult.evaporationRate * 100,
    porosity: simResult.porosity * 100,
    avgTemperature: simResult.avgTemperature,
    simulationTime: 20,
    crustFormed: simResult.crustFormed,
    crustTime: simResult.crustTime,
    residualSolventSurface: simResult.residualSolventSurface,
    residualSolventMiddle: simResult.residualSolventMiddle,
    residualSolventBottom: simResult.residualSolventBottom,
    totalResidualSolvent: simResult.totalResidualSolvent,
    initialSolventRatio: 40,
    coatingThickness: 150,
    dryingStage: simResult.dryingStage,
    constantRateDuration: simResult.constantRateDuration,
    fallingRateStart: simResult.fallingRateStart,
    residualProfile: simResult.residualProfile,
    solventLossHistory: simResult.solventLossHistory,
    data: { test: 'structured_data' }
  };

  const saveResult = await saveSnapshot(snapshotData);
  console.log('  快照保存成功, ID:', saveResult.id);

  const snapshots = await getSnapshots();
  const snapshot = snapshots.find(s => s.id === saveResult.id);

  assert(snapshot !== undefined, '应能从列表中获取保存的快照', '快照存在', '快照不存在');

  if (snapshot) {
    const fieldsToCheck = [
      'residualSolventSurface', 'residualSolventMiddle', 'residualSolventBottom',
      'totalResidualSolvent', 'crustFormed', 'crustTime',
      'initialSolventRatio', 'coatingThickness',
      'dryingStage', 'constantRateDuration', 'fallingRateStart',
      'residualProfile', 'solventLossHistory'
    ];

    for (const field of fieldsToCheck) {
      const value = snapshot[field];
      const exists = value !== undefined && value !== null;
      assert(exists, `快照应包含字段: ${field}`,
        '字段存在且非空',
        value === undefined ? 'undefined' : (value === null ? 'null' : JSON.stringify(value).slice(0, 50)));
    }

    assert(Array.isArray(snapshot.residualProfile) && snapshot.residualProfile.length >= 3,
      'residualProfile应为数组且包含至少3个采样点',
      'Array with >=3 items',
      `类型=${Array.isArray(snapshot.residualProfile)}, 长度=${snapshot.residualProfile?.length || 0}`);

    if (Array.isArray(snapshot.residualProfile) && snapshot.residualProfile.length >= 3) {
      assert(typeof snapshot.residualProfile[0].depth === 'number',
        'residualProfile中depth应为数值', 'number', typeof snapshot.residualProfile[0].depth);
      assert(typeof snapshot.residualProfile[0].residual === 'number',
        'residualProfile中residual应为数值', 'number', typeof snapshot.residualProfile[0].residual);
    }

    assert(Array.isArray(snapshot.solventLossHistory) && snapshot.solventLossHistory.length > 0,
      'solventLossHistory应为非空数组', '非空数组',
      `长度=${snapshot.solventLossHistory?.length || 0}`);

    const validStages = ['constant_rate', 'falling_rate', 'crust_post', 'late_stage', 'none'];
    assert(validStages.includes(snapshot.dryingStage),
      `dryingStage应为有效值之一: ${validStages.join('/')}`,
      validStages.join('/'), snapshot.dryingStage);

    const byIdResult = await getSnapshotById(saveResult.id);
    assert(byIdResult.id === saveResult.id, '通过ID应能获取相同的快照',
      `ID=${saveResult.id}`, `ID=${byIdResult.id}`);
    assert(Array.isArray(byIdResult.residualProfile),
      '通过ID获取的快照应包含residualProfile',
      'Array', Array.isArray(byIdResult.residualProfile) ? 'Array' : typeof byIdResult.residualProfile);
  }
}

async function test5_DryingStageClassification() {
  console.log('\n┌─────────────────────────────────────────────────────────────┐');
  console.log('│  测试5: 干燥阶段分类验证 (传热+传质+扩散+结皮)                 │');
  console.log('└─────────────────────────────────────────────────────────────┘');

  const earlyResult = await simulate({
    temperature: 100, airSpeed: 2,
    initialSolventRatio: 40, coatingThickness: 150,
    simulationTime: 2
  });

  const midResult = await simulate({
    temperature: 100, airSpeed: 2,
    initialSolventRatio: 40, coatingThickness: 150,
    simulationTime: 15
  });

  const lateResult = await simulate({
    temperature: 120, airSpeed: 4,
    initialSolventRatio: 40, coatingThickness: 150,
    simulationTime: 40
  });

  console.log(`  早期(2s): 阶段=${earlyResult.dryingStage}, 表面残留=${earlyResult.residualSolventSurface.toFixed(1)}%`);
  console.log(`  中期(15s): 阶段=${midResult.dryingStage}, 表面残留=${midResult.residualSolventSurface.toFixed(1)}%`);
  console.log(`  后期(40s): 阶段=${lateResult.dryingStage}, 表面残留=${lateResult.residualSolventSurface.toFixed(1)}%, 结皮=${lateResult.crustFormed}`);

  const validStages = ['constant_rate', 'falling_rate', 'crust_post', 'late_stage'];
  assert(validStages.includes(earlyResult.dryingStage),
    '早期阶段应在有效值范围内', validStages.join('/'), earlyResult.dryingStage);
  assert(validStages.includes(midResult.dryingStage),
    '中期阶段应在有效值范围内', validStages.join('/'), midResult.dryingStage);
  assert(validStages.includes(lateResult.dryingStage),
    '后期阶段应在有效值范围内', validStages.join('/'), lateResult.dryingStage);

  assert(earlyResult.residualSolventSurface > midResult.residualSolventSurface,
    '早期表面残留应高于中期',
    `${earlyResult.residualSolventSurface.toFixed(1)}% > ${midResult.residualSolventSurface.toFixed(1)}%`,
    `${earlyResult.residualSolventSurface.toFixed(1)}% vs ${midResult.residualSolventSurface.toFixed(1)}%`);

  assert(typeof earlyResult.constantRateDuration === 'number',
    '应返回constantRateDuration', 'number', typeof earlyResult.constantRateDuration);
  assert(typeof lateResult.fallingRateStart === 'number',
    '应返回fallingRateStart', 'number', typeof lateResult.fallingRateStart);

  assert(typeof earlyResult.dryingStageDisplay === 'string' && earlyResult.dryingStageDisplay.length > 0,
    '应返回中文阶段描述dryingStageDisplay',
    '非空字符串',
    `${typeof earlyResult.dryingStageDisplay}: "${earlyResult.dryingStageDisplay}"`);
}

async function runAllTests() {
  console.log('\n╔════════════════════════════════════════════════════════════════╗');
  console.log('║     电池极片干燥模拟 - 统一干燥动力学框架验证测试               ║');
  console.log('║     框架: HeatTransfer | MassTransfer | Diffusion | CrustFormation ║');
  console.log('╚════════════════════════════════════════════════════════════════╝');

  try { await test0_FrameworkInfo(); } catch (e) { console.error('测试0错误:', e.message); }
  try { await test1_ThicknessVsDryingTime(); } catch (e) { console.error('测试1错误:', e.message); }
  try { await test2_WindSpeedVsEvaporationRate(); } catch (e) { console.error('测试2错误:', e.message); }
  try { await test3_CrustFormation(); } catch (e) { console.error('测试3错误:', e.message); }
  try { await test4_SnapshotResidualData(); } catch (e) { console.error('测试4错误:', e.message); }
  try { await test5_DryingStageClassification(); } catch (e) { console.error('测试5错误:', e.message); }

  console.log('\n┌─────────────────────────────────────────────────────────────┐');
  console.log('│                     测试结果汇总                              │');
  console.log('└─────────────────────────────────────────────────────────────┘');

  console.log(`\n  ✅ 通过: ${testResults.passed}`);
  console.log(`  ❌ 失败: ${testResults.failed}`);
  console.log(`  📊 总计: ${testResults.passed + testResults.failed} 项断言`);

  if (testResults.failures.length > 0) {
    console.log('\n┌─────────────────────────────────────────────────────────────┐');
    console.log('│                     失败用例明细                              │');
    console.log('└─────────────────────────────────────────────────────────────┘');
    testResults.failures.forEach((f, i) => {
      console.log(`\n  ${i + 1}. 测试: ${f.test}`);
      console.log(`     期望: ${f.expected}`);
      console.log(`     实际: ${f.actual}`);
    });
  } else {
    console.log('\n  🎉 所有断言全部通过!');
  }

  console.log('\n┌─────────────────────────────────────────────────────────────┐');
  console.log('│                     所有断言详情                              │');
  console.log('└─────────────────────────────────────────────────────────────┘');
  testResults.assertions.forEach((a, i) => {
    const status = a.status === 'PASS' ? '✅' : '❌';
    console.log(`\n  ${status} ${i + 1}. ${a.name}`);
    if (a.status === 'FAIL') {
      console.log(`     期望: ${a.expected}`);
      console.log(`     实际: ${a.actual}`);
    }
  });

  console.log('\n');
}

runAllTests();
