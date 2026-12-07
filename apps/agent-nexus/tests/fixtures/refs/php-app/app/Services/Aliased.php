<?php

namespace App\Services;

use App\Models\Post as Article;
use App\Blog\Post;

class Aliased
{
    /** @var Article $article */
    private Article $article;

    public function make(): Post
    {
        return new Article();
    }
}
