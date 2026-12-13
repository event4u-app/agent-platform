<?php
// Logs the given user in for this session (the default PHP session cookie). A
// new session id on login, as frameworks do against session fixation.
session_start();
session_regenerate_id(true);
$_SESSION['user'] = (string) ($_GET['user'] ?? 'guest');
header('Content-Type: application/json');
echo json_encode(['user' => $_SESSION['user']]);
