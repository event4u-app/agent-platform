<?php

namespace App\Models;

class Post extends Model
{
    public function again(): self
    {
        return new Post();
    }
}
