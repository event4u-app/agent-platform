<?php

namespace App\Http\Controllers;

use App\Blog\Post;

class BlogController
{
    /** @param Post $post */
    public function show(Post $post): Post
    {
        return Post::find(1) ?? new Post();
    }
}
