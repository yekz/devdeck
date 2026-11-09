console.log('worker started');
let n = 0;
setInterval(() => {
  n += 1;
  console.log(`worker tick #${n} · ${new Date().toLocaleTimeString('zh-CN')}`);
  if (n % 5 === 0) console.log('worker: 处理了一批任务，共 ' + n * 3 + ' 条');
}, 2000);
