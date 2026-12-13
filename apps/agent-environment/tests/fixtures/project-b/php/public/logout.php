<?php
// Ends this session.
session_start();
$_SESSION = [];
session_destroy();
header('Content-Type: application/json');
echo json_encode(['user' => null]);
