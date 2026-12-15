<?php
// Mail: POST to and subject sends a mail, GET lists the subjects the mail
// catcher holds.
require '/srv/lib/services.php';
header('Content-Type: application/json');
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    smtp_send(getenv('SMTP_HOST') ?: 'mail', 'shop@example.com', (string) ($_POST['to'] ?? 'someone@example.com'), (string) ($_POST['subject'] ?? ''), 'Sent by the shop.');
    http_response_code(201);
}
$box = json_decode((string) @file_get_contents((getenv('MAILBOX_URL') ?: 'http://mail:8025') . '/api/v1/messages'), true);
echo json_encode(['subjects' => array_map(fn ($m) => $m['Subject'] ?? '', $box['messages'] ?? [])]);
