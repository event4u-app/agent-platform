<?php
// Uploaded files: POST name and body stores a file, GET lists the files.
header('Content-Type: application/json');
$dir = getenv('UPLOADS_DIR') ?: '/srv/uploads';
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $name = (string) ($_POST['name'] ?? '');
    if (!preg_match('/^[A-Za-z0-9._-]{1,100}$/', $name) || $name[0] === '.') {
        http_response_code(400);
        echo json_encode(['error' => 'a plain file name']);
        exit;
    }
    file_put_contents("$dir/$name", (string) ($_POST['body'] ?? ''));
    http_response_code(201);
}
$names = array_values(array_filter(scandir($dir) ?: [], fn ($n) => $n[0] !== '.'));
echo json_encode(['files' => $names]);
