<?php
// The worker: takes jobs from the queue and records each run on the job, with
// the host that ran it and how often it ran.
require '/srv/lib/services.php';

$queue = getenv('QUEUE_HOST') ?: 'queue';
$me = gethostname();
for (;;) {
    try {
        $job = redis_call($queue, ['BRPOP', 'jobs', '2'], 10);
        if ($job === null) {
            continue;
        }
        $payload = $job[1];
        redis_call($queue, ['HINCRBY', "job:$payload", 'runs', '1']);
        redis_call($queue, ['HSET', "job:$payload", 'done_by', $me]);
    } catch (Throwable $e) {
        fwrite(STDERR, 'worker: ' . $e->getMessage() . "\n");
        sleep(1);
    }
}
