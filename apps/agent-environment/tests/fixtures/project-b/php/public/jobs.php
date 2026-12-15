<?php
// The job queue: POST payload queues a job for the worker, GET ?payload= says
// how often it ran and which host ran it.
require '/srv/lib/services.php';
header('Content-Type: application/json');
$host = getenv('QUEUE_HOST') ?: 'queue';
$payload = (string) ($_REQUEST['payload'] ?? '');
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    redis_call($host, ['LPUSH', 'jobs', $payload]);
    http_response_code(201);
}
$fields = redis_call($host, ['HGETALL', "job:$payload"]) ?? [];
$job = [];
for ($i = 0; $i + 1 < count($fields); $i += 2) {
    $job[$fields[$i]] = $fields[$i + 1];
}
echo json_encode(['payload' => $payload, 'runs' => (int) ($job['runs'] ?? 0), 'done_by' => $job['done_by'] ?? null]);
