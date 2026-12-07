<?php

namespace App\Http\Controllers;

use App\Models\Post;

class PostController
{
    /**
     * @param Post[] $posts
     * @return array<int, Post>
     */
    public function index(array $posts): array
    {
        return Post::query()->get();
    }

    public function show(?Post $post): Post|null
    {
        // App\Models\Post in a plain comment is not a reference.
        return $post;
    }
}
