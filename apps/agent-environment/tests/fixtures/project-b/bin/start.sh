#!/bin/sh
# The PHP built-in server for the public folder.
exec php -S 0.0.0.0:8080 -t /srv/app/public
