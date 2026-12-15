<?php
// The cache: POST key and value stores the value, GET ?key= reads it back.
require '/srv/lib/services.php';
header('Content-Type: application/json');
$host = getenv('CACHE_HOST') ?: 'cache';
$key = (string) ($_REQUEST['key'] ?? '');
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    redis_call($host, ['SET', "cache:$key", (string) ($_POST['value'] ?? '')]);
    http_response_code(201);
}
echo json_encode(['key' => $key, 'value' => redis_call($host, ['GET', "cache:$key"])]);
