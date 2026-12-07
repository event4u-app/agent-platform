<?php

namespace App\Models;

class Comment extends Model
{
    /**
     * @return Post
     */
    public function post(): Post
    {
        return new Post();
    }

    // Post here is only a comment.
    /* new Post() inside a block comment */
}
