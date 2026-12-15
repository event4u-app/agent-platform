<?php
// Clients for the backing services over plain sockets, so the image needs no
// extension: Redis (RESP) for the cache and the queue, SMTP for mail.

/** One Redis command on `$host`; the reply as PHP values. A broken connection is opened again next time. */
function redis_call(string $host, array $args, int $timeout = 5)
{
    static $conns = [];
    try {
        if (!isset($conns[$host])) {
            $s = @fsockopen($host, 6379, $errno, $errstr, $timeout);
            if (!$s) {
                throw new RuntimeException("$host: $errstr");
            }
            $conns[$host] = $s;
        }
        $s = $conns[$host];
        stream_set_timeout($s, $timeout);
        $cmd = '*' . count($args) . "\r\n";
        foreach ($args as $a) {
            $a = (string) $a;
            $cmd .= '$' . strlen($a) . "\r\n" . $a . "\r\n";
        }
        fwrite($s, $cmd);
        return redis_read($s);
    } catch (Throwable $e) {
        unset($conns[$host]);
        throw $e;
    }
}

function redis_read($s)
{
    $line = fgets($s);
    if ($line === false) {
        throw new RuntimeException('the connection closed');
    }
    $rest = substr($line, 1, -2);
    switch ($line[0]) {
        case '+':
            return $rest;
        case '-':
            throw new RuntimeException($rest);
        case ':':
            return (int) $rest;
        case '$':
            if ((int) $rest < 0) {
                return null;
            }
            $want = (int) $rest + 2;
            $data = '';
            while (strlen($data) < $want) {
                $chunk = fread($s, $want - strlen($data));
                if ($chunk === false || $chunk === '') {
                    throw new RuntimeException('the connection closed');
                }
                $data .= $chunk;
            }
            return substr($data, 0, -2);
        case '*':
            if ((int) $rest < 0) {
                return null;
            }
            $out = [];
            for ($i = 0; $i < (int) $rest; $i++) {
                $out[] = redis_read($s);
            }
            return $out;
    }
    throw new RuntimeException('an unexpected reply');
}

/** Sends one plain-text mail through the SMTP server at `$host`:1025. */
function smtp_send(string $host, string $from, string $to, string $subject, string $body): void
{
    $s = @fsockopen($host, 1025, $errno, $errstr, 5);
    if (!$s) {
        throw new RuntimeException("$host: $errstr");
    }
    stream_set_timeout($s, 5);
    $expect = function (int $code) use ($s): void {
        do {
            $line = fgets($s);
            if ($line === false) {
                throw new RuntimeException('the mail server closed the connection');
            }
        } while (strlen($line) > 3 && $line[3] === '-');
        if ((int) substr($line, 0, 3) !== $code) {
            throw new RuntimeException(trim($line));
        }
    };
    $say = function (string $cmd, int $code) use ($s, $expect): void {
        fwrite($s, $cmd . "\r\n");
        $expect($code);
    };
    // A header value never carries a line break (no header injection).
    $clean = fn (string $v): string => preg_replace('/[\r\n]+/', ' ', $v);
    $expect(220);
    $say('HELO shop', 250);
    $say('MAIL FROM:<' . $clean($from) . '>', 250);
    $say('RCPT TO:<' . $clean($to) . '>', 250);
    $say('DATA', 354);
    $text = preg_replace('/^\./m', '..', str_replace(["\r\n", "\r"], "\n", $body));
    fwrite($s, 'From: <' . $clean($from) . ">\r\nTo: <" . $clean($to) . ">\r\nSubject: " . $clean($subject) . "\r\n\r\n" . str_replace("\n", "\r\n", $text) . "\r\n.\r\n");
    $expect(250);
    $say('QUIT', 221);
    fclose($s);
}
