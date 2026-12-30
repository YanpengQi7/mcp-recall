/**
 * Test data for `npm run eval`. All entries are invented for this test. They are
 * not real incidents, and the queries were written by the same author, so the
 * numbers compare versions of this code. They do not predict your results.
 */

/** [title, body, a query that should find it, in other words where possible] */
export const notes = [
  ["Checkout pods OOMKilled every night", "Heap grew until the kernel killed the container. The local cache had no size limit and its TTL was set in milliseconds instead of seconds. Fix: bound the cache.", "service runs out of memory while traffic is low"],
  ["Connection pool exhausted after a deploy", "All workers waited for a free Postgres connection. The new code opened a transaction and then called a slow HTTP API inside it. Fix: call the API before the transaction.", "requests hang waiting for a database connection"],
  ["Redis failover left clients on the old primary", "After the failover the clients kept sockets to the demoted node and got READONLY errors. Fix: reconnect on READONLY.", "writes rejected by the cache after a new leader was elected"],
  ["Certificate expired on the internal gateway", "Renewal ran, but the proxy never reloaded the file. Fix: reload the proxy from the renewal hook and alert 14 days before expiry.", "TLS handshake errors between services although renewal is automated"],
  ["Kafka consumer lag grew without errors", "One message took longer than max.poll.interval.ms, so the group kept rebalancing. Fix: smaller batches and a longer interval.", "queue backlog keeps rising but the logs look clean"],
  ["DNS lookups took five seconds in the cluster", "UDP packets were lost in conntrack when A and AAAA queries raced. Fix: node-local DNS cache.", "random 5s latency on outgoing calls from containers"],
  ["Disk full on the primary database", "An unused replication slot kept the WAL files. Fix: drop the slot and set max_slot_wal_keep_size.", "Postgres storage keeps growing though tables are small"],
  ["Retry storm after a short outage", "Every client retried at once, three layers deep, and kept the backend down. Fix: a retry budget and jitter.", "backend cannot recover because callers send too much traffic"],
  ["Health check passed while the service was frozen", "The liveness endpoint only returned 200 and did not touch the event loop queue. Fix: check that work makes progress.", "load balancer kept sending users to a stuck instance"],
  ["Cron job ran twice at the clock change", "The schedule used local time, and the hour from one to two came twice. Fix: run schedules in UTC.", "daily report was generated two times in autumn"],
  ["Deploy rolled back because the migration locked a table", "ALTER TABLE waited behind a long SELECT and blocked every query after it. Fix: set lock_timeout and retry.", "schema change stopped all reads"],
  ["Latency spikes from garbage collection", "Large JSON payloads were parsed in one piece and caused long pauses. Fix: stream the parser.", "p99 jumps every few minutes with high CPU in the runtime"],
  ["Webhook handler processed payments twice", "The provider retried after our timeout and we had no idempotency key. Fix: store the event id with a unique index.", "customers were charged two times"],
  ["S3 uploads failed only for large files", "The proxy limited the request body to 10 MB. Fix: presigned multipart uploads that skip the proxy.", "413 error when users attach a video"],
  ["Autoscaler did not add pods", "Resource requests were missing, so CPU utilisation could not be computed. Fix: set requests on every container.", "replica count stays the same under heavy load"],
  ["GPU inference server stopped answering", "One request with a very long prompt filled the KV cache and the scheduler preempted all others forever. Fix: limit the prompt length.", "LLM endpoint stuck, no tokens are produced"],
  ["Runbook: fail over the primary database", "1. Stop writes. 2. Check that replica lag is zero. 3. Promote the replica. 4. Point the service name at it. 5. Start writes.", "steps to promote a standby"],
  ["Runbook: rotate the signing keys", "1. Publish the new public key. 2. Wait for the cache time of the JWKS. 3. Sign with the new key. 4. Remove the old one after the longest token lifetime.", "how do I change the JWT secret without logging users out"],
  ["Runbook: drain a node", "Cordon it, evict the pods with a grace period, and wait for the disruption budget. Never delete the pods by hand.", "take a Kubernetes machine out of service safely"],
  ["Decision: SQLite for the desktop tool", "One user, one file, no server to run. We accept a single writer.", "why did we not use Postgres for the local app"],
  ["Decision: no service mesh for now", "Six services do not justify the sidecar cost and the upgrade work. Look again at twenty services.", "reasons against Istio"],
  ["Decision: feature flags live in the repository", "Flags are reviewed like code and have an end date. We gave up instant changes.", "where are toggles stored and why"],
  ["Tip: git bisect with a script", "git bisect run ./test.sh finds the bad commit without manual steps. Exit code 125 skips a commit that does not build.", "find which change introduced a regression automatically"],
  ["Tip: curl shows where time is spent", "Use --write-out with time_namelookup, time_connect and time_starttransfer.", "measure DNS and connect time of an HTTP request"],
];

/**
 * A second query for each of the notes, in the same order. The ranking was chosen
 * with the queries above and then checked with these, unchanged.
 */
export const secondQueries = [
  "container restarts at night with exit code 137",
  "all threads are blocked on the pool since the release",
  "READONLY You can't write against a read only replica",
  "is there something to check when a renewed cert is not used",
  "consumer group keeps rebalancing",
  "why is name resolution slow in kubernetes",
  "WAL files are never removed",
  "how do we stop clients from hammering a service that is coming back",
  "the probe says healthy but nothing is processed",
  "job executed two times because of daylight saving time",
  "ALTER TABLE made the whole site hang",
  "what caused the long pauses when parsing big payloads",
  "the same event was delivered more than once",
  "nginx body size limit",
  "HPA does nothing although the pods are busy",
  "vLLM hangs on a huge prompt",
  "the primary Postgres server is dead, what do I do",
  "replace the key that signs our tokens",
  "evict everything from a worker before maintenance",
  "which database did we pick for the single user program",
  "should we install a sidecar proxy for every service",
  "how do we turn a feature on or off",
  "search the history for the commit that broke the test",
  "see how long each phase of a request takes on the command line",
];

/** An exact term, and the index of the only note that contains it. */
export const exactTerms = [
  ["OOMKilled", 0], ["READONLY", 2], ["max.poll.interval.ms", 4], ["conntrack", 5], ["max_slot_wal_keep_size", 6],
  ["lock_timeout", 10], ["multipart", 13], ["preempted", 15], ["JWKS", 17], ["cordon", 18], ["sidecar", 20], ["time_starttransfer", 23],
];

/** The same for Chinese: weak in the English model, so keyword search matters. */
export const chineseNotes = [
  ["数据库连接池耗尽", "所有线程都在等待空闲连接。原因是事务里调用了很慢的外部接口。修复：把接口调用移到事务之外。", "连接池满了怎么办"],
  ["证书过期导致网关报错", "自动续期成功了，但是代理没有重新加载证书文件。修复：续期后触发重新加载。", "网关证书没有更新"],
  ["消息队列积压", "单条消息处理时间过长，消费者组不断重平衡。修复：减小批量。", "消费者处理太慢，队列积压"],
  ["磁盘写满", "废弃的复制槽保留了大量日志文件。修复：删除复制槽并设置上限。", "复制槽占用磁盘"],
  ["支付回调重复扣款", "对方超时后重试，我们没有做幂等。修复：用事件编号做唯一索引。", "用户被重复扣款"],
  ["健康检查正常但服务卡死", "存活探针只返回成功，没有检查实际进度。修复：检查任务是否推进。", "服务卡死了但是探针正常"],
  ["大文件上传失败", "代理限制了请求体大小。修复：使用分片上传。", "上传视频失败"],
  ["定时任务执行了两次", "调度使用本地时间，夏令时切换时重复执行。修复：统一使用世界时间。", "夏令时定时任务重复"],
];

/** [old note, the note that replaced it, query]: the newer one should come first. */
export const replaced = [
  [["Restart procedure for the search cluster", "Restart all nodes at the same time after stopping the indexer."], ["Restart procedure for the search cluster", "Restart one node at a time and wait for green. Never restart all nodes together."], "how to restart the search cluster"],
  [["Log retention is 30 days", "Application logs are kept for 30 days in the hot tier."], ["Log retention is now 14 days", "Application logs are kept for 14 days, then moved to cold storage."], "how long do we keep logs"],
  [["Deploys are frozen on Fridays", "Do not deploy after Thursday evening."], ["Deploys on Fridays are allowed before noon", "The freeze ended. Deploy before noon and stay online for an hour."], "can I deploy on Friday"],
  [["Use the bastion host for database access", "Open an SSH tunnel through the bastion host."], ["Database access goes through the identity proxy", "The bastion host is gone. Log in through the identity proxy."], "how to get access to the database"],
  [["Escalate paging problems to the platform team", "Call the platform on-call person."], ["Escalate paging problems to the observability team", "The observability team owns paging now."], "who owns paging problems"],
  [["Set the client timeout to 30 seconds", "The upstream needs up to 25 seconds."], ["Set the client timeout to 5 seconds", "The upstream answers in 2 seconds since the rewrite. Fail fast."], "which client timeout should I set"],
];

/** The same lesson as notes[i], in other words. */
export const reworded = [
  [0, "Memory leak killed the checkout containers overnight", "The in-process cache was unbounded because the expiry unit was wrong, so memory rose until the OOM killer acted. Limit the cache size."],
  [1, "Database connections ran out following a release", "A slow external call was made within an open transaction, so no connection came free. Move the call out of the transaction."],
  [2, "Clients stuck to the demoted Redis node", "After a failover, writes failed with READONLY because old sockets stayed open. Reconnect when that error appears."],
  [3, "Gateway served an expired TLS certificate", "The certificate was renewed on disk but the proxy still used the old one. Reload the proxy after renewal."],
  [4, "Consumer group rebalanced in a loop", "Processing one Kafka message exceeded the poll interval, and lag went up with no error in the logs. Use smaller batches."],
  [5, "Slow name resolution inside Kubernetes", "Racing A and AAAA lookups dropped packets in conntrack and cost five seconds. Run a DNS cache on every node."],
  [6, "WAL filled the database volume", "A forgotten replication slot stopped Postgres from removing old WAL. Drop it and limit the kept size."],
  [7, "Clients overloaded the backend with retries", "Retries at several layers multiplied the load after a brief failure. Add jitter and a retry budget."],
  [8, "Frozen process still reported healthy", "The probe answered 200 without checking real work. Make it verify progress."],
  [10, "Migration blocked production queries", "An ALTER TABLE queued behind a long read and everything else queued behind it. Use a lock timeout."],
  [12, "Duplicate charges from webhook retries", "The payment provider sent the event again after a timeout. Save event ids with a unique constraint."],
  [14, "HPA never scaled up", "CPU requests were not set, so the autoscaler had no utilisation figure. Add resource requests."],
];

/** Different facts that look alike. Both must be stored. */
export const lookalikes = [
  [["Upgrade from Node 18 to 20", "Run the tests, then change the base image."], ["Upgrade from Node 20 to 22", "Run the tests, then change the base image."]],
  [["Staging database password rotation", "Rotate it on the first Monday of the month."], ["Production database password rotation", "Rotate it on the first Monday of the quarter."]],
  [["Kafka retention for the orders topic", "Seven days, because of replay needs."], ["Kafka retention for the clicks topic", "One day, because of its size."]],
  [["Alert when disk usage is over 80%", "Page the owner of the service."], ["Alert when memory usage is over 80%", "Open a ticket for the owner of the service."]],
  [["Runbook: scale the API up", "Raise the replica count by two and watch the database."], ["Runbook: scale the API down", "Lower the replica count by one and watch the latency."]],
  [["Decision: use gRPC between backend services", "Typed contracts and streaming."], ["Decision: use REST for public clients", "Every language can call it without a generated client."]],
];
