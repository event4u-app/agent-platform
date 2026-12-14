<?php
// What this backend is, which shared module it sees and who is logged in.
session_start();
header('Content-Type: application/json');
$shared = @file_get_contents('/srv/shared/VERSION');
echo json_encode([
    'service' => 'shop-php',
    'shared' => $shared === false ? null : trim($shared),
    'marker' => trim((string) @file_get_contents(__DIR__ . '/marker.txt')),
    'user' => $_SESSION['user'] ?? null,
    'greeting' => ini_get('shop.greeting') ?: get_cfg_var('shop.greeting'),
]);
