    // 同一组 CDN 候选共享请求。每个调用方只释放自己的订阅，最后一个离开才停止下载。
    const ImageLoader = (() => {
        const priorities = { current: 4, jump: 3, nearby: 2, preload: 1 };
        const jobs = new Map();
        const stats = { shared: 0, fallbacks: 0, failed: 0 };
        const mobile = () => window.matchMedia('(max-width: 900px), (pointer: coarse)').matches;
        const limit = () => mobile() ? 2 : 4;
        let readerLimit = 0;
        let readerActive = 0;
        let readerPaused = false;
        let active = 0;
        let retryOrder = 0;

        function setReaderLimit(value) {
            const next = ReaderSettings.number('concurrency', value);
            if (next === readerLimit) return;
            readerLimit = next;
            pump();
        }

        function setReaderPaused(paused) {
            if (readerPaused === paused) return;
            readerPaused = paused;
            // 松手后先由阅读器剔除旧窗口的排队订阅，再恢复调度。
            if (!paused) queueMicrotask(pump);
        }

        function releaseSlot(job) {
            if (!job.running) return;
            job.running = false;
            active--;
            if (job.reader) readerActive--;
        }

        function canRun(job, deviceLimit = limit()) {
            if (job.reader && readerPaused) return false;
            // 切换备用源时旧槽位仍计入活跃数。交接或调低上限后，已有请求可结束，但不能超额续用。
            const extra = job.running ? 0 : 1;
            if (!readerLimit) return active + extra <= deviceLimit;
            return job.reader ? readerActive + extra <= readerLimit : active - readerActive + extra <= deviceLimit;
        }

        function finish(job, url) {
            jobs.delete(job.key);
            releaseSlot(job);
            for (const client of job.clients) client.resolve(url);
            job.clients.clear();
            // 批量释放会话时，先让同批排队订阅全部退出，再补位。
            if (url === null) queueMicrotask(pump);
            else pump();
        }

        function attempt(job) {
            const image = new Image();
            const url = job.urls[job.index++];
            image.referrerPolicy = 'no-referrer';
            image.fetchPriority = job.rank >= priorities.jump ? 'high' : 'low';
            const cleanup = abort => {
                clearTimeout(timer);
                image.onload = image.onerror = null;
                if (abort) image.removeAttribute('src');
                job.abort = null;
            };
            const fail = () => {
                cleanup(true);
                if (job.index < job.urls.length) {
                    stats.fallbacks++;
                    if (!canRun(job)) {
                        releaseSlot(job);
                        // jobs 同时保存等待和在途任务，保留下一 URL 索引，插回同优先级队头。
                        job.retryOrder = ++retryOrder;
                        pump();
                    } else attempt(job);
                } else {
                    stats.failed++;
                    finish(job, null);
                }
            };
            const timer = setTimeout(fail, 25000);
            job.abort = () => cleanup(true);
            image.onerror = fail;
            image.onload = () => {
                cleanup(false);
                finish(job, url);
            };
            image.src = url;
        }

        function pump() {
            // 默认共享原总上限。手动指定阅读并发时，预览仍按设备上限调度。
            const deviceLimit = limit();
            while (readerLimit || active < deviceLimit) {
                let next;
                for (const job of jobs.values()) {
                    if (job.running || !canRun(job, deviceLimit)) continue;
                    if (!next || job.rank > next.rank
                        || (job.rank === next.rank && job.retryOrder > next.retryOrder)) next = job;
                }
                if (!next) break;
                next.running = true;
                active++;
                if (next.reader) readerActive++;
                attempt(next);
            }
        }

        function subscribe(pathOrUrls, priority = 'nearby', reader = false) {
            const urls = Array.isArray(pathOrUrls) ? pathOrUrls : buildImageCandidateUrls(pathOrUrls);
            const candidates = [...new Set(urls.filter(Boolean))];
            const key = candidates[0];
            let job = jobs.get(key);
            if (job) stats.shared++;
            else {
                job = { key, urls: candidates, clients: new Set(), index: 0, rank: 0, retryOrder: 0, reader };
                jobs.set(key, job);
            }
            const client = { rank: priorities[priority] || 1, reader };
            const promise = new Promise(resolve => { client.resolve = resolve; });
            job.clients.add(client);
            job.rank = Math.max(job.rank, client.rank);
            if (candidates.length) pump();
            else finish(job, null);
            return {
                promise,
                get queued() { return !job.running && job.clients.has(client); },
                promote(name) {
                    if (!job.clients.has(client)) return;
                    client.rank = Math.max(client.rank, priorities[name] || 1);
                    job.rank = Math.max(job.rank, client.rank);
                },
                cancel() {
                    if (!job.clients.delete(client)) return;
                    client.resolve(null);
                    if (job.clients.size) {
                        const remaining = [...job.clients];
                        job.rank = Math.max(...remaining.map(item => item.rank));
                        // 混合订阅沿用原槽位，最后一个同类订阅退出时才交接。
                        if (!remaining.some(item => item.reader === job.reader)) {
                            job.reader = remaining[0].reader;
                            if (job.running) readerActive += job.reader ? 1 : -1;
                            queueMicrotask(pump);
                        }
                        return;
                    }
                    job.abort?.();
                    finish(job, null);
                }
            };
        }

        function snapshot() {
            let subscribers = 0;
            for (const job of jobs.values()) subscribers += job.clients.size;
            return { ...stats, active, limit: limit(), readerLimit: readerLimit || limit(), readerActive, queued: jobs.size - active, subscribers };
        }

        // 不保留已结束的任务，手动重试会从 attempt 0 重新请求。
        return { subscribe, mobile, snapshot, setReaderLimit, setReaderPaused };
    })();
