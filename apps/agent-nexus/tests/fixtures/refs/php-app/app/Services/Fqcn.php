<?php

namespace App\Services;

class Fqcn
{
    public function run($x)
    {
        $made = new \App\Models\Post();
        $name = \App\Models\Post::class;
        try {
            return $x instanceof \App\Models\Post;
        } catch (\App\Models\PostNotFound $e) {
            return \App\Blog\Post::class;
        }
    }
}
