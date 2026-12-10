import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
const directory = path.resolve(import.meta.dirname,'../../performance')
const data = JSON.parse(await readFile(path.join(directory,'lab-comparison.json'),'utf8'))
const context = JSON.parse(await readFile(path.join(directory,'context-comparison.json'),'utf8'))
const median = values => { const x=[...values].sort((a,b)=>a-b); return x.length%2?x[(x.length-1)/2]:(x[x.length/2-1]+x[x.length/2])/2 }
const metrics = backend => {
  const rows=data.results.filter(row=>row.backend===backend)
  const startup=rows.filter(row=>typeof row.iteration==='number')
  const asr=rows.find(row=>row.result)
  return {
    startup:median(startup.map(row=>row.startupMs)),
    rss:median(startup.map(row=>median(row.idle.map(s=>s.aggregateRssMiB)))),
    modelRss:median(asr.model.map(s=>s.aggregateRssMiB)),
    russian:median(asr.result.results.filter(r=>r.fixture==='russian' && r.iteration>0).map(r=>r.stopToEditorMs)),
    english:median(asr.result.results.filter(r=>r.fixture==='english' && r.iteration>0).map(r=>r.stopToEditorMs))
  }
}
const electron=metrics('electron'), rust=metrics('rust')
const row=(name,key,units='')=>`| ${name} | ${electron[key].toFixed(1)}${units} | ${rust[key].toFixed(1)}${units} |`
await writeFile(path.join(directory,'README.md'),`# Измерения Luma: Electron и Tauri + Rust

Решение: начать перенос. Основной подтверждённый выигрыш — память оболочки;
ускорение распознавания и запуска этими измерениями не подтверждено.

## Сопоставимый эксперимент

${data.environment.cpu}, ${data.environment.platform}/${data.environment.arch}, ядро Darwin ${data.environment.release}.
Один React-интерфейс размером 900×640, одинаковые синтетические записи и один
движок Swift/FluidAudio/Parakeet V3. Пять запусков каждой оболочки с чередованием
порядка; шесть проб памяти в простое после каждого запуска. Двигатель
распознавания запускается по требованию. Загруженная в нём модель одинакова.

| Медиана | Electron | Tauri + Rust |
| --- | ---: | ---: |
${row('RSS в простое, МиБ','rss')}
${row('RSS после распознавания, МиБ','modelRss')}
${row('Запуск до готового React-интерфейса, мс','startup')}
${row('Русская запись → редактор, прогретый движок, мс','russian')}
${row('Английская запись → редактор, прогретый движок, мс','english')}

Экономия RSS в простое: **${((1-rust.rss/electron.rss)*100).toFixed(1)}%**, после распознавания: **${((1-rust.modelRss/electron.modelRss)*100).toFixed(1)}%**.
Результаты распознанного текста совпали между оболочками. На русской записи
есть одинаковая ошибка окончания фразы; смена оболочки не улучшает точность ASR.

RSS — сумма резидентных страниц процессов, включая разделяемые страницы,
**не физический footprint**. Учтены дочерние процессы и новые WebKit XPC
WebContent/Networking/GPU, появившиеся во время изолированной пробы. Посторонний
запуск WebKit во время теста может исказить такую атрибуцию. Это сравнение двух
тестовых оболочек, а не утверждение о размере всей переписанной Luma.

Задержка измерена от подготовленного PCM до обновления общего React-редактора
после двух кадров requestAnimationFrame. Она не включает микрофон, отпускание
глобальной клавиши или вставку в стороннюю программу. По четыре распознавания
каждой фразы на оболочку; таблица исключает первую попытку каждой фразы.
Холодные первые попытки нельзя напрямую сравнивать: порядок и системные кэши
Core ML влияют на результат. Разницу в несколько миллисекунд не считаем
доказательством ускорения ASR. CPU/энергопотребление отдельно не доказаны.

## Проверка активного приложения

На окончательной версии Swift-помощника запуск отдельного процесса для каждой
проверки занял медианно **${context.oneShot.medianMs.toFixed(2)} мс**, p95 **${context.oneShot.p95Ms.toFixed(2)} мс**.
Повторные запросы к одному помощнику: **${context.persistent.medianMs.toFixed(3)} мс**, p95 **${context.persistent.p95Ms.toFixed(3)} мс**.
35 отдельных запусков, 100 повторных запросов после пяти прогревочных.
Перед чтением фокуса помощник обрабатывает ожидающие уведомления macOS.
Сравнение с новым одноразовым помощником после фактической смены активного
приложения встроено в run-lab.mjs. Идентификаторы окон и приложений в отчёт не сохраняются.

## Воспроизведение

1. Установить зависимости проекта и \`prototypes/tauri\`, Rust и инструменты Swift.
2. Собрать Swift helpers. Поместить их в \`.performance-cache/native/\` под именами
   \`cure-voicer-input\` и \`cure-voicer-asr\`; обе оболочки должны использовать одни файлы.
3. Выполнить \`node scripts/performance/create-fixtures.mjs\` (системный синтез речи,
   без личных записей и микрофона).
4. Выполнить \`node scripts/performance/tauri.mjs build --bundles app\`.
5. Завершить сборки и другие тяжёлые задачи, затем
   \`node scripts/performance/run-lab.mjs\` и
   \`node scripts/performance/measure-context.mjs\`.
6. Выполнить \`node scripts/performance/summarize.mjs\`.

Сырые данные: [оболочки](lab-comparison.json), [проверка фокуса](context-comparison.json).
Полноценный первый этап переноса описан в [архитектурном решении](../docs/architecture/tauri-rust.md).
Его отдельная проверка: \`node scripts/performance/smoke-tauri.mjs\`;
она проверяет уже существующий интерфейс Luma, двоичный IPC, ASR, редактор,
SQLite-историю, словарь и шаблоны, а не только минимальный стенд.
`)
console.log(JSON.stringify({electron,rust},null,2))
