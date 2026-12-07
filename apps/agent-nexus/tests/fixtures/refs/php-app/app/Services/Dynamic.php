<?php

namespace App\Services;

class Dynamic
{
    public function make(string $name)
    {
        $class = 'App\\Models\\' . $name;
        return new $class();
    }
}
