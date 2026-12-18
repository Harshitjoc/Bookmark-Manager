'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyBookmark, summarizeCollections, applyCollections } = require('../src/main/collections');

test('classifies common sites into sensible collections', () => {
  assert.equal(classifyBookmark({ url: 'https://github.com/octo/repo', title: 'octo/repo' }).name, 'Development');
  assert.equal(classifyBookmark({ url: 'https://www.youtube.com/watch?v=abc', title: 'Something' }).name, 'Video');
  assert.equal(classifyBookmark({ url: 'https://open.spotify.com/show/123', title: 'A show' }).name, 'Podcasts');
  assert.equal(classifyBookmark({ url: 'https://www.bbc.com/news/world-1', title: 'World' }).name, 'News');
  assert.equal(classifyBookmark({ url: 'https://www.udemy.com/course/some-course/', title: 'Course' }).name, 'Learning');
  assert.equal(classifyBookmark({ url: 'https://www.amazon.in/dp/ABC', title: 'Buy thing' }).name, 'Shopping');
});

test('unknown sites fall back to Other', () => {
  const r = classifyBookmark({ url: 'https://example.com/something', title: 'Example' });
  assert.equal(r.name, 'Other');
});

test('summarizeCollections counts live bookmarks by collection', () => {
  const items = [
    { id: '1', url: 'https://github.com/a/b', title: 'a' },
    { id: '2', url: 'https://github.com/c/d', title: 'b' },
    { id: '3', url: 'https://bbc.com/news/x', title: 'n' },
    { id: '4', url: 'https://example.com', title: 'x', removed: true },
  ];
  const summary = summarizeCollections(items);
  const dev = summary.find((s) => s.name === 'Development');
  const news = summary.find((s) => s.name === 'News');
  assert.equal(dev.count, 2);
  assert.equal(news.count, 1);
  assert.ok(!summary.some((s) => s.bookmarkIds.includes('4')));
});

test('applyCollections creates folders and moves only unfiled bookmarks', () => {
  const data = {
    bookmarks: [
      { id: '1', url: 'https://github.com/a/b', title: 'a', tags: [], folderId: null },
      { id: '2', url: 'https://bbc.com/news/x', title: 'n', tags: [], folderId: 'f_existing' },
      { id: '3', url: 'https://open.spotify.com/show/1', title: 'p', tags: [], folderId: null },
    ],
    folders: [{ id: 'f_existing', name: 'Mine', parentId: null }],
  };
  const r = applyCollections(data, { onlyUnfiled: true, addTags: true });
  const b1 = r.data.bookmarks.find((b) => b.id === '1');
  const b2 = r.data.bookmarks.find((b) => b.id === '2');
  const b3 = r.data.bookmarks.find((b) => b.id === '3');
  assert.ok(b1.folderId && b1.folderId !== 'f_existing');
  assert.equal(b2.folderId, 'f_existing'); // untouched
  assert.ok(b3.folderId);
  assert.ok(b1.tags.includes('Development'));
  assert.ok(b3.tags.includes('Podcasts'));
  assert.equal(r.createdFolders >= 2, true);
});
