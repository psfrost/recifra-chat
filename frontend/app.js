const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('ru', {maximumFractionDigits: 1});
const percent = new Intl.NumberFormat('ru', {style: 'percent', maximumFractionDigits: 1});
const n = (value) => value == null ? '—' : number.format(value);
const p = (value) => percent.format(value);
const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const granularity = {day: 'По дням', week: 'По неделям', month: 'По месяцам'};
const formats = {
    text: 'Текст', photo: 'Фото', video_file: 'Видео', video_message: 'Видеосообщения',
    audio_file: 'Аудио', voice_message: 'Голосовые', animation: 'Анимации',
    sticker: 'Стикеры', file: 'Файлы', poll: 'Опросы',
};
let file;
let report;
let people = new Map();
let messageById = new Map();
let activeFilters = new URLSearchParams();
let grouping = 'month';
let indicator = 'messages';
let selection = [];
let shown = 0;
let loading = false;
let comparing = false;
let revision = 0;

function element(tag, value, className) {
    const node = document.createElement(tag);
    if (value != null) node.textContent = value;
    if (className) node.className = className;
    return node;
}

function heading(id, title) {
    const section = $(id);
    section.replaceChildren(element('h2', title));
    return section;
}

function button(label, action, className = 'link') {
    const control = element('button', label, className);
    control.type = 'button';
    control.addEventListener('click', action);
    return control;
}

function table(headers, rows, className) {
    const wrap = element('div', null, 'scroll');
    const grid = element('table', null, className);
    const header = grid.createTHead().insertRow();
    for (const label of headers) {
        const cell = element('th', label);
        cell.scope = 'col';
        header.append(cell);
    }
    const body = grid.createTBody();
    for (const row of rows) {
        const tr = body.insertRow();
        row.forEach((value, index) => {
            const cell = element(index === 0 ? 'th' : 'td');
            if (index === 0) cell.scope = 'row';
            cell.append(value instanceof Node ? value : String(value ?? '—'));
            tr.append(cell);
        });
    }
    wrap.append(grid);
    return wrap;
}

function box(title, ...children) {
    const node = element('div');
    node.append(element('h3', title), ...children);
    return node;
}

function split(...children) {
    const node = element('div', null, 'split');
    node.append(...children);
    return node;
}

function fold(title, content) {
    const details = element('details', null, 'group');
    details.append(element('summary', title), content);
    return details;
}

function ranking(entries, label = 'Значение') {
    if (!entries.length) return element('p', 'Нет данных');
    const rows = entries.map(({value, count}) => [value ?? 'Неизвестно', n(count)]);
    const result = element('div');
    result.append(table([label, 'Количество'], rows.slice(0, 10)));
    if (rows.length > 10) result.append(fold('Остальные', table([label, 'Количество'], rows.slice(10))));
    return result;
}

const author = (id) => people.get(id) || id || 'Неизвестный автор';
const format = (kind) => formats[kind] || kind;
const localDate = (date) => date ? date.slice(0, 10).split('-').reverse().join('.') : '—';
const localTime = (date) => localDate(date) + ' ' + date.slice(11, 16);

function timezone(offset) {
    const absolute = Math.abs(offset);
    return 'UTC' + (offset < 0 ? '−' : '+') + String(Math.floor(absolute / 60)).padStart(2, '0')
        + ':' + String(absolute % 60).padStart(2, '0');
}

function duration(seconds) {
    if (seconds == null) return '—';
    if (seconds < 60) return n(seconds) + ' с';
    if (seconds < 3600) return n(seconds / 60) + ' мин';
    if (seconds < 86400) return n(seconds / 3600) + ' ч';
    return n(seconds / 86400) + ' дн.';
}

function selectionSummary(messages) {
    const count = (values) => {
        const totals = new Map();
        for (const value of values) totals.set(value, (totals.get(value) || 0) + 1);
        return [...totals].sort((a, b) => b[1] - a[1]).slice(0, 5)
            .map(([value, total]) => value + ' (' + n(total) + ')').join(', ');
    };
    const sections = [
        ['Авторы', count(messages.map(message => author(message.author_id)))],
        ['Слова', count(messages.flatMap(message => message.text.toLowerCase().match(/\p{L}+/gu) || []))],
        ['Домены', count(messages.flatMap(message => message.domains || []))],
        ['Явные ответы', n(messages.filter(message => message.reply_to_id != null).length)],
    ];
    return fold('Состав выборки', split(...sections.map(([label, value]) => box(label, element('p', value || '—')))));
}

function showMessages(title, messages, summarize = false) {
    selection = messages;
    shown = 0;
    $('message-title').textContent = title;
    $('message-count').textContent = 'Сообщений: ' + n(messages.length);
    $('message-list').replaceChildren();
    $('selection-summary').replaceChildren(...(summarize && messages.length ? [selectionSummary(messages)] : []));
    addMessages();
    $('messages').scrollTop = 0;
    $('messages').showModal();
}

function addMessages() {
    const page = selection.slice(shown, shown + 50);
    for (const message of page) {
        const li = element('li');
        const meta = [localTime(message.date), format(message.format), '#' + message.id];
        if (message.reply_to_id != null) meta.push('Ответ на #' + message.reply_to_id);
        if (message.reaction_count) meta.push('Реакций: ' + n(message.reaction_count));
        li.append(element('strong', author(message.author_id)), element('br'),
            element('small', meta.join(' / ')), element('p', message.text || '«' + format(message.format) + '»'));
        $('message-list').append(li);
    }
    shown += page.length;
    $('more').hidden = shown >= selection.length;
}

function periodKey(date, unit) {
    if (unit === 'month') return date.slice(0, 7);
    const day = date.slice(0, 10);
    if (unit === 'day') return day;
    const monday = new Date(day + 'T00:00:00Z');
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
    return monday.toISOString().slice(0, 10);
}

function periods(unit) {
    const rows = report.activity.series[unit];
    const firstDay = activeFilters.get('start') || report.overview.start?.slice(0, 10);
    const lastDay = activeFilters.get('end') || report.overview.end?.slice(0, 10);
    if (!firstDay || !lastDay) return rows;
    const first = periodKey(firstDay, unit);
    const last = periodKey(lastDay, unit);
    const lookup = new Map(rows.map(row => [row.period, row]));
    const cursor = new Date(first.length === 7 ? first + '-01T00:00:00Z' : first + 'T00:00:00Z');
    const result = [];
    while (result.length < 1500) {
        const key = cursor.toISOString().slice(0, first.length);
        if (key > last) return result;
        result.push(lookup.get(key) || {period: key, messages: 0, authors: 0});
        if (unit === 'month') cursor.setUTCMonth(cursor.getUTCMonth() + 1);
        else cursor.setUTCDate(cursor.getUTCDate() + (unit === 'week' ? 7 : 1));
    }
    return rows;
}

function select(options, current, label) {
    const input = element('select');
    input.setAttribute('aria-label', label);
    for (const [value, caption] of Object.entries(options)) {
        const option = element('option', caption);
        option.value = value;
        input.append(option);
    }
    input.value = current;
    return input;
}

function renderActivity() {
    const section = heading('activity', 'Динамика');
    const unit = select(granularity, grouping, 'Группировка');
    const metric = select({messages: 'Сообщения', authors: 'Уникальные авторы'}, indicator, 'Показатель');
    const toolbar = element('div', null, 'toolbar');
    const plot = element('div', null, 'scroll');
    toolbar.append(unit, metric);
    section.append(toolbar, plot);

    function draw() {
        grouping = unit.value;
        indicator = metric.value;
        const rows = periods(grouping);
        if (!rows.length) {
            plot.replaceChildren(element('p', 'За выбранный период сообщений нет.'));
            return;
        }
        const maximum = rows.reduce((max, row) => Math.max(max, row[indicator]), 1);
        const chart = element('div', null, 'chart');
        for (const row of rows) {
            const key = row.period;
            const label = key.length === 7 ? key.slice(5) + '.' + key.slice(0, 4) : localDate(key);
            const slot = element('div', null, 'slot');
            const bar = button('', () => showMessages(label, report.messages.filter(
                message => periodKey(message.date, grouping) === key), true), 'bar');
            bar.style.height = Math.max(4, row[indicator] / maximum * 140) + 'px';
            bar.title = label + ' / ' + metric.selectedOptions[0].text + ': ' + n(row[indicator]);
            bar.setAttribute('aria-label', bar.title);
            bar.textContent = rows.length <= 18 ? n(row[indicator]) : '';
            slot.append(bar, element('small', grouping === 'month' ? key.slice(5) + '.' + key.slice(2, 4) : label.slice(0, 5)));
            chart.append(slot);
        }
        plot.replaceChildren(chart);
    }

    unit.addEventListener('change', draw);
    metric.addEventListener('change', draw);
    draw();
    const {peak_days: peaks, longest_gap: gap} = report.activity;
    if (peaks.length) {
        const count = report.activity.series.day.find(row => row.period === peaks[0]).messages;
        const peak = button('Открыть дни пика', () => {
            const days = new Set(peaks);
            showMessages('Дни пика', report.messages.filter(message => days.has(message.date.slice(0, 10))), true);
        });
        const text = element('p', 'Пик: ' + n(count) + ' сообщ. за день. ' + peaks.slice(0, 5).map(localDate).join(', ')
            + (peaks.length > 5 ? ' и ещё ' + n(peaks.length - 5) : '') + '. ');
        text.append(peak);
        section.append(text);
        section.append(element('p', gap
            ? 'Самый длинный перерыв: ' + n(gap.inactive_days) + ' дн. между ' + localDate(gap.after) + ' и ' + localDate(gap.before)
            : 'Между активными днями перерывов нет.'));
    }
}

function cellButton(count, max, label, action) {
    const control = button(n(count), action, 'cell');
    const level = Math.round(count / Math.max(1, max) * 100);
    control.style.setProperty('--level', level + '%');
    if (level >= 58) control.style.setProperty('--cell-ink', 'white');
    control.title = label + ': ' + n(count);
    control.setAttribute('aria-label', control.title);
    return control;
}

function renderHeat() {
    const section = heading('heat', 'По дням недели и часам');
    section.append(element('p', timezone(report.timezone_offset_minutes)));
    const heat = report.activity.heatmap;
    const max = Math.max(...heat.flat());
    const hours = Array.from({length: 24}, (_, hour) => String(hour).padStart(2, '0'));
    section.append(table(['День', ...hours], heat.map((row, day) => [
        weekdays[day], ...row.map((count, hour) => {
            const label = weekdays[day] + ', ' + hours[hour] + ':00';
            return cellButton(count, max, label, () => showMessages(label, report.messages.filter(message => {
                const date = new Date(message.date.slice(0, 10) + 'T00:00:00Z');
                return (date.getUTCDay() + 6) % 7 === day && Number(message.date.slice(11, 13)) === hour;
            })));
        }),
    ]), 'heat'));
}

function renderPeople() {
    const section = heading('people', 'Участники');
    section.append(element('p', 'Доля сообщений трёх самых активных авторов: ' + p(report.overview.top_3_author_share)));
    section.append(report.participants.length ? table(
        ['Автор', 'Сообщения', 'Доля', 'Активные дни', 'Медиана символов'],
        report.participants.map(row => [
            button(author(row.id), () => showMessages(author(row.id), report.messages.filter(
                message => message.author_id === row.id))),
            n(row.count), p(row.share), n(row.active_days), n(row.median_text_length),
        ]),
    ) : element('p', 'В выборке нет участников.'));
}

function renderReplies() {
    const section = heading('replies', 'Ответы');
    const data = report.replies;
    section.append(element('p', [
        'Явные ответы: ' + n(data.count) + ' (' + p(report.overview.message_count ? data.count / report.overview.message_count : 0) + ')',
        'Медиана до первого ответа: ' + duration(data.median_first_reply_seconds),
        'Исходное сообщение отсутствует в экспорте: ' + n(data.missing_parent_count),
        'Исходное сообщение вне выборки: ' + n(data.parent_outside_filter_count),
    ].join(' / ')));
    if (data.matrix.length) {
        const ids = report.participants.map(row => row.id);
        const matrix = new Map(data.matrix.map(row => [JSON.stringify([row.from_author_id, row.to_author_id]), row.count]));
        const max = data.matrix.reduce((highest, row) => Math.max(highest, row.count), 0);
        section.append(fold('Матрица ответов', table(['Автор ответа / Получатель', ...ids.map(author)], ids.map(from => [
            author(from), ...ids.map(to => {
                const count = matrix.get(JSON.stringify([from, to]));
                const label = author(from) + ' → ' + author(to);
                return count ? cellButton(count, max, label, () => showMessages(label, report.messages.filter(
                    message => message.author_id === from && messageById.get(message.reply_to_id)?.author_id === to,
                ))) : '—';
            }),
        ]), 'matrix')));
    }
    if (data.longest_chains.length) {
        section.append(fold('Самые длинные цепочки', table(['Цепочка', 'Сообщений'], data.longest_chains.map(chain => [
            button('С сообщения #' + chain[0], () => showMessages('Цепочка с #' + chain[0], chain.map(id => messageById.get(id)))),
            n(chain.length),
        ]))));
    }
}

function renderReactions() {
    const data = report.reactions;
    const section = heading('reactions', 'Реакции');
    section.append(element('p', n(data.count) + ' реакций на ' + n(data.reacted_message_count)
        + ' сообщениях (' + p(data.reacted_message_share) + ')'));
    if (!data.count) return;
    section.append(split(box('Популярные реакции', ranking(data.by_reaction, 'Реакция')),
        box('Больше всего реакций', table(['Сообщение', 'Реакции'], data.top_messages.map(row => {
            const message = messageById.get(row.message_id);
            const preview = message.text.trim();
            return [
                button(preview ? preview.slice(0, 72) + (preview.length > 72 ? '…' : '') : format(message.format),
                    () => showMessages('Сообщение #' + message.id, [message])),
                n(row.count),
            ];
        })))));
}

function distribution(data, label, caption) {
    const kinds = report.formats.totals.map(row => row.format);
    return table([label, ...kinds.map(format)], Object.entries(data).sort(
        ([left], [right]) => left.localeCompare(right),
    ).map(([key, counts]) => [caption(key), ...kinds.map(kind => n(counts[kind] || 0))]));
}

function renderDetails() {
    const section = heading('details', 'Дополнительные метрики');
    const {formats: media, text, metadata} = report;
    const formatGroup = element('div');
    formatGroup.append(table(['Формат', 'Сообщения', 'Доля', 'Размер', 'Длительность'], media.totals.map(row => [
            format(row.format), n(row.count), p(row.share), row.bytes == null ? '—' : n(row.bytes / 1048576) + ' МиБ',
            duration(row.duration_seconds),
        ])), fold('По участникам', distribution(media.by_author, 'Участник', author)),
        fold('По месяцам', distribution(media.by_month, 'Месяц', key => key)));
    section.append(fold('Форматы и вложения', formatGroup));
    const links = element('div');
    links.append(element('p', 'Со ссылками: ' + n(text.messages_with_links) + ' (' + p(text.messages_with_links_share) + ')'),
        split(...[
            ['words', 'Слова'], ['phrases', 'Фразы'], ['emoji', 'Эмодзи'], ['custom_emoji', 'Пользовательские эмодзи'],
            ['mentions', 'Упоминания'], ['hashtags', 'Хештеги'], ['domains', 'Домены'],
        ].filter(([key]) => text[key]).map(([key, title]) => box(title, ranking(text[key])))));
    section.append(fold('Текст и ссылки', links));
    const metadataGroup = element('div');
    metadataGroup.append(element('p', [
        'Пересылки: ' + n(metadata.forwarded_count) + ' (' + p(metadata.forwarded_share) + ')',
        'Через ботов: ' + n(metadata.via_bot_count),
        'С правками: ' + n(metadata.edited_count) + ' (' + p(metadata.edited_share) + ')',
    ].join(' / ')), split(box('Источники пересылок', ranking(metadata.forwarding_sources)),
        box('Боты', ranking(metadata.bots)), box('Служебные события', ranking(metadata.service_actions))));
    section.append(fold('Пересылки, боты и правки', metadataGroup));
    if (text.word_activity?.rows.length) {
        section.append(fold('Динамика частых слов', table(['Месяц', ...text.word_activity.words],
            text.word_activity.rows.map(row => [row.month, ...row.counts.map(n)]))));
    }
}

function render() {
    const overview = report.overview;
    messageById = new Map(report.messages.map(message => [message.id, message]));
    $('chat').textContent = report.chat.name || 'Отчёт по чату';
    $('period').textContent = overview.start
        ? localDate(overview.start) + ' — ' + localDate(overview.end) + ' / ' + timezone(report.timezone_offset_minutes)
        : 'В выборке нет сообщений / ' + timezone(report.timezone_offset_minutes);
    $('overview').replaceChildren(...[
        [overview.message_count, 'Сообщения'], [overview.author_count, 'Участники'],
        [overview.active_days, 'Активные дни'], [overview.median_messages_per_active_day, 'Медиана за активный день'],
        [overview.service_event_count, 'Служебные события'],
    ].map(([value, label]) => {
        const tile = element('div', null, 'metric');
        tile.append(element('strong', n(value)), element('span', label));
        return tile;
    }));
    renderActivity();
    renderHeat();
    renderPeople();
    renderReplies();
    renderReactions();
    renderDetails();
}

function status(message, error = false) {
    $('status').textContent = message;
    $('status').hidden = !message;
    $('status').classList.toggle('error', error);
}

async function analyze(upload, filters) {
    const body = new FormData();
    body.append('file', upload);
    const response = await fetch('/api/analyze?' + filters, {method: 'POST', body});
    if (response.status === 413) throw new Error('Файл превышает лимит загрузки в 64 МиБ.');
    if (response.status === 400) throw new Error('Не удалось разобрать файл. Выберите JSON-экспорт истории одного чата Telegram.');
    if (!response.ok) throw new Error('Сервер не смог построить отчёт. Попробуйте ещё раз.');
    return response.json();
}

function filterParams(form) {
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(form)) if (value) params.append(key, value);
    if (params.get('start') && params.get('end') && params.get('start') > params.get('end')) {
        throw new Error('Дата начала должна быть раньше даты окончания или совпадать с ней.');
    }
    return params;
}

function syncAuthors() {
    const checked = $('author-options').querySelectorAll('input:checked').length;
    $('author-summary').textContent = checked ? 'Выбрано: ' + n(checked) : 'Все участники';
}

async function load(upload, filters, initial = false) {
    if (loading) return;
    loading = true;
    $('choose').disabled = $('replace').disabled = true;
    $('filters').querySelectorAll('button').forEach(control => {
        control.disabled = true;
    });
    status(initial ? 'Загружаем файл и строим отчёт…' : 'Обновляем отчёт…');
    try {
        const next = await analyze(upload, filters);
        if (initial) {
            file = upload;
            people = new Map(next.participants.map(row => [row.id, row.name || row.id]));
            $('filters').reset();
            $('comparison').reset();
            $('author-options').replaceChildren(...next.participants.map(row => {
                const label = element('label');
                const input = element('input');
                input.type = 'checkbox';
                input.name = 'author_id';
                input.value = row.id;
                label.append(input, author(row.id));
                return label;
            }));
            syncAuthors();
        }
        $('author-summary').parentElement.open = false;
        report = next;
        activeFilters = filters;
        revision += 1;
        $('comparison-result').replaceChildren();
        render();
        $('welcome').hidden = true;
        $('report').hidden = $('replace').hidden = false;
        status('');
    } catch (error) {
        status(error instanceof TypeError ? 'Не удалось связаться с сервером. Попробуйте ещё раз.' : error.message, true);
    } finally {
        loading = false;
        $('choose').disabled = $('replace').disabled = false;
        $('filters').querySelectorAll('button').forEach(control => {
            control.disabled = false;
        });
    }
}

function upload(selected) {
    if (!selected || loading) return;
    if (!/\.json$/i.test(selected.name) && selected.type !== 'application/json') {
        status('Выберите файл с расширением .json.', true);
        return;
    }
    load(selected, new URLSearchParams(), true);
}

$('choose').onclick = $('replace').onclick = () => $('file').click();
$('file').onchange = () => {
    upload($('file').files[0]);
    $('file').value = '';
};
$('drop').ondragover = (event) => {
    event.preventDefault();
    $('drop').classList.add('drag');
};
$('drop').ondragleave = (event) => {
    if (!$('drop').contains(event.relatedTarget)) $('drop').classList.remove('drag');
};
$('drop').ondrop = (event) => {
    event.preventDefault();
    $('drop').classList.remove('drag');
    upload(event.dataTransfer.files[0]);
};
$('more').onclick = addMessages;
$('author-options').onchange = syncAuthors;
$('filters').onsubmit = (event) => {
    event.preventDefault();
    try {
        load(file, filterParams(event.currentTarget));
    } catch (error) {
        status(error.message, true);
    }
};
$('clear-filters').onclick = () => {
    $('filters').reset();
    syncAuthors();
    load(file, new URLSearchParams());
};
$('comparison').onsubmit = async (event) => {
    event.preventDefault();
    if (comparing || loading) return;
    const currentRevision = revision;
    const output = $('comparison-result');
    const submit = event.submitter;
    try {
        const filters = filterParams(event.currentTarget);
        for (const id of activeFilters.getAll('author_id')) filters.append('author_id', id);
        comparing = true;
        submit.disabled = true;
        output.textContent = 'Сравниваем периоды…';
        const comparison = await analyze(file, filters);
        if (currentRevision !== revision) return;
        const rows = [
            ['Сообщения', report.overview.message_count, comparison.overview.message_count],
            ['Участники', report.overview.author_count, comparison.overview.author_count],
            ['Активные дни', report.overview.active_days, comparison.overview.active_days],
            ['Явные ответы', report.replies.count, comparison.replies.count],
            ['Реакции', report.reactions.count, comparison.reactions.count],
            ['Сообщения со ссылками', report.text.messages_with_links, comparison.text.messages_with_links],
        ];
        output.replaceChildren(table(['Показатель', 'Текущая выборка',
                    localDate(filters.get('start')) + ' — ' + localDate(filters.get('end')), 'Разница'],
                rows.map(([label, current, other]) => [label, n(current), n(other), (other > current ? '+' : '') + n(other - current)])),
            split(box('Частые слова в текущей выборке', ranking(report.text.words.slice(0, 10), 'Слово')),
                box('Частые слова в другом периоде', ranking(comparison.text.words.slice(0, 10), 'Слово'))));
    } catch (error) {
        if (currentRevision === revision) output.textContent = error.message;
    } finally {
        comparing = false;
        if (submit) submit.disabled = false;
    }
};
