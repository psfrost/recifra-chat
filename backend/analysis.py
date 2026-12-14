import re
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from statistics import median
from urllib.parse import urlsplit


EMOJI = re.compile(
    r"(?:[0-9#*]\ufe0f?\u20e3|[\U0001f1e6-\U0001f1ff]{2}|"
    r"[\U0001f300-\U0001faff\u2600-\u27bf]\ufe0f?[\U0001f3fb-\U0001f3ff]?"
    r"(?:\u200d[\U0001f300-\U0001faff\u2600-\u27bf]\ufe0f?[\U0001f3fb-\U0001f3ff]?)*)"
)


def infer_offset(records):
    for record in records:
        try:
            local = datetime.fromisoformat(record["date"]).replace(tzinfo=timezone.utc)
            offset = int((local.timestamp() - int(record["date_unixtime"])) / 60)
            if -1439 <= offset <= 1439:
                return offset
        except (KeyError, TypeError, ValueError, OverflowError):
            continue
    return 0


def text_entities(record):
    if isinstance(record.get("text_entities"), list):
        return record["text_entities"]
    value = record.get("text", "")
    if isinstance(value, str):
        return [{"type": "plain", "text": value}]
    if isinstance(value, list):
        return [
            {"type": "plain", "text": item} if isinstance(item, str) else item
            for item in value
        ]
    return []


def ranking(counter, limit=None):
    return [{"value": value, "count": count} for value, count in counter.most_common(limit)]


def period_keys(date):
    monday = date - timedelta(days=date.weekday())
    return {
        "day": date.date().isoformat(),
        "week": monday.date().isoformat(),
        "month": date.strftime("%Y-%m"),
    }


def analyze(data, offset=None, start=None, end=None, author_ids=()):
    if not isinstance(data, dict) or not isinstance(data.get("messages"), list):
        raise ValueError("Expected a Telegram chat export with a messages array")
    records = data["messages"]
    if any(not isinstance(record, dict) for record in records):
        raise ValueError("Each message must be an object")

    if offset is None:
        offset = infer_offset(records)
    zone = timezone(timedelta(minutes=offset))
    source = {}
    selected = []
    service = Counter()
    filters = set(author_ids)

    for record in records:
        kind = record.get("type")
        if kind not in {"message", "service"}:
            continue
        try:
            timestamp = int(record["date_unixtime"])
            date = datetime.fromtimestamp(timestamp, zone)
            message_id = record["id"]
            if type(message_id) is not int:
                raise ValueError
        except (KeyError, TypeError, ValueError, OverflowError, OSError):
            raise ValueError("Each message or service event must have an integer id and a valid date_unixtime") from None

        author = record.get("from_id" if kind == "message" else "actor_id")
        if kind == "message":
            if message_id in source:
                raise ValueError("Message IDs must be unique")
            source[message_id] = (timestamp, author)

        local_day = date.date()
        if (start and local_day < start) or (end and local_day > end):
            continue
        if filters and author not in filters:
            continue
        if kind == "service":
            service[record.get("action") or "unknown"] += 1
        else:
            selected.append((timestamp, message_id, date, record))

    selected.sort(key=lambda item: (item[0], item[1]))
    total = len(selected)
    selected_ids = {item[1] for item in selected}
    heatmap = [[0] * 24 for _ in range(7)]
    activity = {period: defaultdict(list) for period in ("day", "week", "month")}
    participants = defaultdict(list)
    media = Counter()
    media_by_author = defaultdict(Counter)
    media_by_month = defaultdict(Counter)
    sizes = Counter()
    durations = Counter()
    words, phrases, domains, mentions, hashtags, emoji = (Counter() for _ in range(6))
    forwarding_sources, bots = Counter(), Counter()
    ordinary_emoji = Counter()
    words_by_month = defaultdict(Counter)
    links_count = forwarded = edited = bot_count = 0

    matrix = Counter()
    first_replies = {}
    reply_count = missing = outside = 0
    chain_parent = {}
    chain_length = {}
    chain_children = set()
    reactions = Counter()
    reacted = []
    messages = []

    for timestamp, message_id, date, record in selected:
        author = record.get("from_id")
        keys = period_keys(date)
        heatmap[date.weekday()][date.hour] += 1
        entities = [entity for entity in text_entities(record) if isinstance(entity, dict)]
        body = "".join(str(entity.get("text", "")) for entity in entities)
        if author is not None:
            participants[author].append((record.get("from"), keys["day"], len(body)))
        for period, key in keys.items():
            activity[period][key].append(author)

        media_type = (
            "photo" if "photo" in record else
            record.get("media_type") or (
                "poll" if "poll" in record else "file" if "file" in record else "text"
            )
        )
        media[media_type] += 1
        media_by_month[keys["month"]][media_type] += 1
        if author is not None:
            media_by_author[author][media_type] += 1
        byte_count = record.get("photo_file_size" if media_type == "photo" else "file_size")
        if isinstance(byte_count, int) and byte_count >= 0:
            sizes[media_type] += byte_count
        duration = record.get("duration_seconds")
        if isinstance(duration, int) and duration >= 0:
            durations[media_type] += duration

        tokens = re.findall(r"[^\W\d_]+", body.casefold())
        words.update(tokens)
        words_by_month[keys["month"]].update(tokens)
        ordinary_emoji.update(EMOJI.findall("".join(
            str(entity.get("text", "")) if entity.get("type") != "custom_emoji" else " "
            for entity in entities
        )))
        phrases.update(f"{left} {right}" for left, right in zip(tokens, tokens[1:]))
        has_link = False
        message_domains = set()
        for entity in entities:
            kind = entity.get("type")
            value = str(entity.get("text", ""))
            if kind in {"link", "text_link"}:
                has_link = True
                url = str(entity.get("href", "")) if kind == "text_link" else value
                try:
                    host = urlsplit(url if "://" in url else "//" + url).hostname
                except ValueError:
                    host = None
                if host:
                    domains[host] += 1
                    message_domains.add(host)
            elif kind == "mention":
                mentions[value.casefold()] += 1
            elif kind == "hashtag":
                hashtags[value.casefold()] += 1
            elif kind == "custom_emoji":
                emoji[value] += 1
        links_count += has_link
        if "forwarded_from" in record or "forwarded_from_id" in record:
            forwarded += 1
            forwarding_sources[record.get("forwarded_from") or record.get("forwarded_from_id")] += 1
        if record.get("via_bot"):
            bot_count += 1
            bots[record["via_bot"]] += 1
        edited += "edited" in record or "edited_unixtime" in record

        parent = record.get("reply_to_message_id")
        chain_length[message_id] = 1
        if parent is not None:
            reply_count += 1
            if parent not in source:
                missing += 1
            elif parent not in selected_ids:
                outside += 1
            else:
                parent_timestamp, parent_author = source[parent]
                if author is not None and parent_author is not None:
                    matrix[author, parent_author] += 1
                if timestamp >= parent_timestamp and parent != message_id:
                    first_replies.setdefault(parent, timestamp - parent_timestamp)
                if parent in chain_length and parent != message_id:
                    chain_parent[message_id] = parent
                    chain_length[message_id] = chain_length[parent] + 1
                    chain_children.add(parent)

        reaction_total = 0
        for reaction in record.get("reactions") or []:
            count = reaction.get("count", 0)
            if isinstance(count, int) and count > 0:
                value = reaction.get("emoji") or reaction.get("document_id") or "unknown"
                reactions[value] += count
                reaction_total += count
        if reaction_total:
            reacted.append({"message_id": message_id, "count": reaction_total})

        messages.append({
            "id": message_id, "author_id": author, "date": date.isoformat(),
            "text": body, "format": media_type, "reply_to_id": parent,
            "reaction_count": reaction_total, "domains": sorted(message_domains),
        })

    days = sorted(activity["day"])
    day_counts = [len(activity["day"][day]) for day in days]
    peak = max(day_counts, default=0)
    gap = max(
        ((datetime.fromisoformat(right) - datetime.fromisoformat(left)).days - 1, left, right)
        for left, right in zip(days, days[1:])
    ) if len(days) > 1 else None
    authors = sorted(
        (
            {"id": author, "name": next((row[0] for row in reversed(rows) if row[0]), None),
             "count": len(rows), "share": len(rows) / total,
             "active_days": len({row[1] for row in rows}),
             "median_text_length": median(row[2] for row in rows)}
            for author, rows in participants.items()
        ),
        key=lambda item: (-item["count"], item["id"]),
    )
    longest = sorted(
        (key for key, count in chain_length.items() if count > 1 and key not in chain_children),
        key=chain_length.__getitem__, reverse=True,
    )[:10]
    chains = []
    for leaf in longest:
        path = [leaf]
        while path[-1] in chain_parent:
            path.append(chain_parent[path[-1]])
        chains.append(list(reversed(path)))

    frequent_words = [word for word, _ in words.most_common(8)]
    return {
        "chat": {key: data.get(key) for key in ("id", "name", "type")},
        "timezone_offset_minutes": offset,
        "overview": {
            "message_count": total, "author_count": len(authors),
            "start": messages[0]["date"] if messages else None,
            "end": messages[-1]["date"] if messages else None,
            "active_days": len(days),
            "median_messages_per_active_day": median(day_counts) if days else None,
            "top_3_author_share": sum(author["share"] for author in authors[:3]),
            "service_event_count": service.total(),
        },
        "activity": {
            "series": {
                period: [
                    {"period": key, "messages": len(values), "authors": len(set(values) - {None})}
                    for key, values in sorted(buckets.items())
                ]
                for period, buckets in activity.items()
            },
            "heatmap": heatmap,
            "peak_days": [day for day, count in zip(days, day_counts) if count == peak],
            "longest_gap": {"inactive_days": gap[0], "after": gap[1], "before": gap[2]}
            if gap and gap[0] else None,
        },
        "participants": authors,
        "replies": {
            "count": reply_count, "missing_parent_count": missing,
            "parent_outside_filter_count": outside,
            "answered_message_count": len(first_replies),
            "answered_message_share": len(first_replies) / total if total else 0,
            "median_first_reply_seconds": median(first_replies.values()) if first_replies else None,
            "matrix": [
                {"from_author_id": pair[0], "to_author_id": pair[1], "count": count}
                for pair, count in matrix.most_common()
            ],
            "longest_chains": chains,
        },
        "reactions": {
            "count": reactions.total(), "reacted_message_count": len(reacted),
            "reacted_message_share": len(reacted) / total if total else 0,
            "by_reaction": ranking(reactions),
            "top_messages": sorted(reacted, key=lambda row: row["count"], reverse=True)[:20],
        },
        "formats": {
            "totals": [{"format": kind, "count": count, "share": count / total,
                        "bytes": sizes.get(kind), "duration_seconds": durations.get(kind)}
                       for kind, count in media.most_common()],
            "by_author": dict(media_by_author), "by_month": dict(media_by_month),
        },
        "text": {
            "words": ranking(words, 100),
            "word_activity": {
                "words": frequent_words,
                "rows": [
                    {"month": month, "counts": [counts[word] for word in frequent_words]}
                    for month, counts in sorted(words_by_month.items()) if frequent_words
                ],
            },
            "emoji": ranking(ordinary_emoji),
            "phrases": ranking(phrases, 100),
            "domains": ranking(domains), "mentions": ranking(mentions),
            "hashtags": ranking(hashtags), "custom_emoji": ranking(emoji),
            "messages_with_links": links_count,
            "messages_with_links_share": links_count / total if total else 0,
        },
        "metadata": {
            "forwarded_count": forwarded, "forwarded_share": forwarded / total if total else 0,
            "forwarding_sources": ranking(forwarding_sources),
            "edited_count": edited, "edited_share": edited / total if total else 0,
            "via_bot_count": bot_count, "bots": ranking(bots), "service_actions": ranking(service),
        },
        "messages": messages,
    }
