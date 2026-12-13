<?php
// Logs the given user in for this session (the default PHP session cookie).
session_start();
$_SESSION['user'] = (string) ($_GET['user'] ?? 'guest');
header('Content-Type: application/json');
echo json_encode(['user' => $_SESSION['user']]);
