<?php

namespace App\Providers;

use Illuminate\Database\Eloquent\Relations\Relation;

class AppServiceProvider
{
    public function boot(): void
    {
        Relation::enforceMorphMap([
            'post' => \App\Models\Post::class,
            'blog-post' => \App\Blog\Post::class,
        ]);
    }
}
