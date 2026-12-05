'use strict';

// settings are kept in browser.storage.local, shared across all containers
var storage = {};

// load settings from extension storage, migrating from localStorage once
function initStorage(callback) {
	chrome.storage.local.get(null, function(items) {
		storage = items || {};

		// one-time migration from localStorage (pre-2.1 versions)
		var legacy = [];
		for (var i = 0; i < localStorage.length; i++) {
			var key = localStorage.key(i);
			if (/^(options|column|open)\./.test(key))
				legacy.push(key);
		}
		if (legacy.length > 0 && Object.keys(storage).length === 0) {
			for (var j = 0; j < legacy.length; j++) {
				storage[legacy[j]] = localStorage.getItem(legacy[j]);
				localStorage.removeItem(legacy[j]);
			}
			chrome.storage.local.set(storage);
		}
		callback();
	});
}

// write a settings key to the in-memory cache and extension storage
function storageSet(key, value) {
	if (value != null) {
		storage[key] = value;
		var item = {};
		item[key] = value;
		chrome.storage.local.set(item);
	} else {
		delete storage[key];
		chrome.storage.local.remove(key);
	}
}

// render a single bookmark node
function render(node, target) {
	if (node.type == 'separator' || node.url && node.url.startsWith('place:')) {
		console.warn('skipping: ', node);
		return;
	}

	var li = document.createElement('li');
	var a = document.createElement('a');

	var url = node.url;
	if (url)
		a.href = url;
	else
		a.tabIndex = 0;

	var text = node.title || node.name || '';
	if (!text && node.title === null) text = node.url || '';
	a.innerText = text;

	if (node.tooltip) a.title = node.tooltip;
	setClass(a, node);

	a.insertBefore(getIcon(node), a.firstChild);

	if (node.action) {
		a.onclick = function(event) {
			return node.action(event);
		};
	} else if (url) {
		var newtab = getConfig('newtab');
		if (newtab == 1) {
			// new foreground tab
			a.target = '_blank';
		} else if (newtab == 2) {
			// new background tab
			a.onclick = function(e) {
				openLink(node, newtab);
				return false;
			};
		}
		// fix opening about: and file:/// urls
		var urlStart = url.substring(0, 6);
		if (urlStart === 'about:' || urlStart === 'file:/'){
			a.onclick = function(e) {
				openLink(node, newtab || (e.ctrlKey ? 2 : 0));
				return false;
			};
			a.onauxclick = function(e) {
				if (e.button == 1) {
					openLink(node, 2);
					return false;
				}
			}
		}
	} else if (!node.children)
		a.style.pointerEvents = 'none';

	li.appendChild(a);

	// folder
	if (node.children) {
		// render children
		if (a.open || getConfig('remember_open') && storage['open.' + node.id]) {
			setClass(a, node, true);
			a.open = true;
			getChildrenFunction(node)(function(result) {
				renderAll(result, li);
			});
		}

		// click handlers
		addFolderHandlers(node, a);
		enableDragFolder(node, a);
	}

	target.appendChild(li);
	return li;
}

// render an array of bookmark nodes
function renderAll(nodes, target, toplevel) {
	var ul = document.createElement('ul');
	for (var i = 0; i < nodes.length; i++) {
		var node = nodes[i];
		// skip extensions and duplicated child folders
		if (toplevel || !coords[node.id])
			render(node, ul);
	}
	if (ul.childNodes.length === 0)
		render({ id: 'empty', title: L('< Empty >') }, ul);
	if (toplevel)
		target.appendChild(ul);
	else {
		// wrap child ul for animation
		var wrap = document.createElement('div');
		wrap.appendChild(ul);
		target.appendChild(wrap);
	}
	updateTooltips();
	return ul;
}

// synthesizes the special virtual folder node for a given id
function syntheticNode(id) {
	switch (id) {
		case 'top':
			return { title: L('Most visited'), id: 'top', children: true };
		case 'recent':
			return { title: L('Recent bookmarks'), id: 'recent', children: true };
		case 'closed':
			return { title: L('Recently closed'), id: 'closed', children: true };
	}
	return { id: id, children: true };
}

// fetch the rendered node list of a column (without touching the DOM)
function fetchColumn(index, callback) {
	var ids = columns[index];
	if (ids.length == 1 && !getConfig('show_root'))
		getChildrenFunction({id: ids[0]})(function(result) {
			callback(result || []);
		});
	else if (ids.length > 0) {
		var parts = new Array(ids.length);
		var pending = ids.length;
		// get all nodes for the column in parallel
		ids.forEach(function(id, i) {
			getSubTree(id, function(result) {
				parts[i] = result || [];
				if (--pending === 0) {
					var list = [];
					for (var j = 0; j < parts.length; j++)
						list = list.concat(parts[j]);
					callback(list);
				}
			});
		});
	} else
		callback([]);
}

// fetch the node lists of all columns in parallel
function collectColumns(done) {
	var lists = new Array(columns.length);
	var pending = columns.length;
	if (pending === 0) return done(lists);
	columns.forEach(function(_, index) {
		fetchColumn(index, function(list) {
			lists[index] = list;
			if (--pending === 0) done(lists);
		});
	});
}

// re-hydrate a cached node list: special folders get fresh localized titles
function hydrateColumnList(list) {
	var nodes = [];
	for (var i = 0; i < list.length; i++) {
		var node = list[i];
		if (node && node.id && (node.id == 'top' || node.id == 'recent' || node.id == 'closed'))
			nodes.push(syntheticNode(node.id));
		else if (node && node.id)
			nodes.push(node);
	}
	return nodes;
}

// create a column element and render the given node list into it
function renderColumnDOM(index, list, target) {
	var column = document.createElement('div');
	column.className = 'column';
	column.style.width = (1 / columns.length) * 100 + '%';

	// enable drag and drop
	enableDragColumn(index, column);

	target.appendChild(column);
	// single-folder columns render without the top-level duplicate filter
	var toplevel = !(columns[index].length == 1 && !getConfig('show_root'));
	renderAll(hydrateColumnList(list), column, toplevel);
	addColumnHandlers(index, column);
}

// render all columns to main div; a cached snapshot paints instantly,
// fresh data is fetched in the background and re-renders on any change
function renderColumns(useSnapshot) {
	// clear main div
	var target = document.getElementById('main');
	while (target.hasChildNodes())
		target.removeChild(target.lastChild);

	var snap = null;
	if (useSnapshot && storage['snapshot'] &&
			JSON.stringify(storage['snapshot'].columns) === JSON.stringify(columns))
		snap = storage['snapshot'].cols;

	if (snap) {
		// instant paint from the cached snapshot
		for (var i = 0; i < columns.length; i++)
			renderColumnDOM(i, snap[i] || [], target);
		enableDragDrop();
	}

	// fetch fresh lists in the background
	collectColumns(function(lists) {
		var fresh = JSON.stringify(lists);
		if (fresh.length < 262144)
			storageSet('snapshot', { columns: columns, cols: lists });
		if (!snap) {
			// no snapshot: render from fresh data
			for (var i = 0; i < columns.length; i++)
				renderColumnDOM(i, lists[i], target);
			enableDragDrop();
		} else if (fresh !== JSON.stringify(snap)) {
			// cached snapshot was stale: re-render with fresh data
			while (target.hasChildNodes())
				target.removeChild(target.lastChild);
			for (var i = 0; i < columns.length; i++)
				renderColumnDOM(i, lists[i], target);
			enableDragDrop();
		}
	});
}

// enables click and context menu for given folder
function addFolderHandlers(node, a) {
	// click handler
	a.onclick = function() {
		toggle(node, a, getChildrenFunction(node));
		return false;
	};

	// context menu handler
	var items = getMenuItems(node);

	// column layout items
	if (!getConfig('lock')) {
		items.push(null);// spacer
		items.push({
			label: L('Create new column'),
			action: function() {
				addColumn([node.id]);
			}
		});

		if (coords[node.id]) {
			var pos = coords[node.id];
			if (pos.y > 0)
				items.push({
					label: L('Move folder up'),
					action: function() {
						addRow(node.id, pos.x, pos.y - 1);
					}
				});
			if (pos.y < columns[pos.x].length - 1)
				items.push({
					label: L('Move folder down'),
					action: function() {
						addRow(node.id, pos.x, pos.y + 2);
					}
				});
			if (pos.x > 0)
				items.push({
					label: L('Move folder left'),
					action: function() {
						addRow(node.id, pos.x - 1);
					}
				});
			if (pos.x < columns.length - 1)
				items.push({
					label: L('Move folder right'),
					action: function() {
						addRow(node.id, pos.x + 1);
					}
				});
			if (root.indexOf(node.id) < 0)
				items.push({
					label: L('Remove folder'),
					action: function() {
						removeRow(pos.x, pos.y);
					}
				});
		}
	}

	a.oncontextmenu = function(event) {
		renderMenu(items, event.pageX, event.pageY);
		return false;
	};
}

// enables context menu for given column
function addColumnHandlers(index, ul) {
	var items = [];
	var ids = columns[index];

	// single folder items
	if (ids.length == 1)
		items = getMenuItems({id: ids[0]});

	// column layout items
	if (!getConfig('lock') && columns.length > 1) {
		items.push(null);// spacer
		if (index > 0)
			items.push({
				label: L('Move column left'),
				action: function() {
					addColumn(ids, index - 1);
				}
			});
		if (index < columns.length - 1)
			items.push({
				label: L('Move column right'),
				action: function() {
					addColumn(ids, index + 2);
				}
			});
		items.push({
			label: L('Remove column'),
			action: function() {
				removeColumn(index);
			}
		});
		if (ids.length == 1) {
			if (index > 0)
				items.push({
					label: L('Move folder left'),
					action: function() {
						addRow(ids[0], index - 1);
					}
				});
			if (index < columns.length - 1)
				items.push({
					label: L('Move folder right'),
					action: function() {
						addRow(ids[0], index + 1);
					}
				});
		}
	}

	if (items.length > 0)
		ul.oncontextmenu = function(event) {
			if (event.target.tagName == 'A' || event.target.parentNode.tagName == 'A')
				return true;
			renderMenu(items, event.pageX, event.pageY);
			return false;
		};
}

// gets context menu items for given node
function getMenuItems(node) {
	var items = [];
		items.push({
			label: L('Open all links in folder'),
			action: function() {
				openLinks(node);
			}
		});
	if (node.id == 'closed') {
		items.push(null);// spacer
		items.push({
			label: L('History'),
			action: function() {
				openLink({ url: 'about:history' }, 1);
			}
		});
		items.push({
			label: L('Clear browsing data'),
			action: function() {
				openLink({ url: 'about:preferences#privacy' }, 1);
			}
		});
	}
	return items;
}

// wraps click handler for menu items
function onMenuClick(item) {
	return function() {
		item.action();
		return false;
	};
}

// renders a popup menu at given coordinates
function renderMenu(items, x, y) {
	var ul = document.createElement('ul');
	ul.className = 'menu';
	for (var i = 0; i < items.length; i++) {
		var li = document.createElement('li');
		if (items[i]) {
			var a = document.createElement('a');
			a.innerText = items[i].label;
			a.tabIndex = 0;
			a.onclick = onMenuClick(items[i]);

			li.appendChild(a);
		} else if (i > 0 && i < items.length - 1)
			li.appendChild(document.createElement('hr'));
		else
			continue;

		ul.appendChild(li);
	}
	document.body.appendChild(ul);
	ul.style.left = Math.max(Math.min(x, window.innerWidth + window.scrollX - ul.clientWidth), 0) + 'px';
	ul.style.top = Math.max(Math.min(y, window.innerHeight + window.scrollY - ul.clientHeight), 0) + 'px';
	ul.onmousedown = function(event) {
		event.stopPropagation();
		return true;
	};

	setTimeout(function() {
		document.onclick = function() {
			closeMenu(ul);
			return true;
		};
		document.onmousedown = function() {
			closeMenu(ul);
			return true;
		};
		document.oncontextmenu = function() {
			closeMenu(ul);
			return true;
		};
		document.onkeydown = function(event) {
			if (event.keyCode == 27)
				closeMenu(ul);
			return true;
		};
	}, 20);
	return ul;
}

// removes the given popup menu
function closeMenu(ul) {
	document.body.removeChild(ul);
	document.onclick = null;
	document.onmousedown = null;
	document.oncontextmenu = null;
	document.onkeydown = null;
}

var dragIds;

// enable drag and drop of column
function enableDragColumn(id, column) {
	if (getConfig('lock'))
		return;

	column.draggable = true;

	column.ondragstart = function(event) {
		dragIds = columns[id];
		event.dataTransfer.setData('text/plain', JSON.stringify(dragIds));
		event.dataTransfer.effectAllowed = 'move';
		this.classList.add('dragstart');
	};
	column.ondragend = function(event) {
		dragIds = null;
		this.classList.remove('dragstart');
		clearDropTarget();
	};
}

var dropTarget;

// enable drag and drop of folder
function enableDragFolder(node, a) {
	if (getConfig('lock'))
		return;

	a.draggable = true;
	a.ondragstart = function(event) {
		dragIds = [node.id];
		event.stopPropagation();
		event.dataTransfer.setData('text/plain', JSON.stringify(dragIds));
		event.dataTransfer.effectAllowed = 'move copy';
		this.classList.add('dragstart');
	};
	a.ondragend = function(event) {
		dragIds = null;
		this.classList.remove('dragstart');
		clearDropTarget();
	};
}

// init drag and drop handlers
function enableDragDrop() {
	var main = document.getElementById('main');

	if (getConfig('lock')) {
		main.ondragover = null;
		main.ondragleave = null;
		main.ondrop = null;
		return;
	}

	main.ondragover = function(event) {
		event.preventDefault();
		event.dataTransfer.dropEffect = 'move';
		// highlight drop target
		var target = getDropTarget(event);
		if (target) {
			clearDropTarget();
			dropTarget = target;
			var bordercss = 'solid 2px ' + getConfig('font_color');
			if (target.tagName == 'LI' || target.tagName == 'UL') {
				if (isAbove(event.pageY, target)) {
					target.style.borderBottom = bordercss;
					target.style.margin = '0 0 -2px 0';
				} else {
					target.style.borderTop = bordercss;
					target.style.margin = '-2px 0 0 0';
				}
			} else if (target.className == 'column') {
				if (event.pageX - target.offsetLeft > target.clientWidth / 2) {
					target.style.borderRight = bordercss;
					target.style.margin = '0';
				} else {
					target.style.borderLeft = bordercss;
					target.style.margin = '0 2px 0 -2px';
				}
			}
		}
		return false;
	};

	main.ondragleave = function(event) {
		clearDropTarget();
	};

	main.ondrop = function(event) {
		event.stopPropagation();

		var target = getDropTarget(event);
		if (!target)
			return false;

		// calculate drop coordinates
		var x = getDropX(target, event);
		var y = getDropY(target, event);

		if (dragIds.length == 1 && y != null)
			addRow(dragIds[0], x, y);
		else {
			if (event.pageX - target.offsetLeft > target.clientWidth / 2)
				x++;
			addColumn(dragIds, x);
		}

		return false;
	};
}

// gets proper drop target element
function getDropTarget(event) {
	if (!dragIds)
		return null;
	var target = event.target;
	if (target && (target.tagName == 'A' || target.parentNode.tagName == 'A') && dragIds.length == 1) {
		// get parent folder until toplevel
		while (target &&
			target.parentNode.parentNode &&
			target.parentNode.parentNode.className != 'column') {
			// target should be LI
			target = target.parentNode;
		}
		// if single-folder column, get the UL
		if (target && target.tagName == 'LI' &&
			columns[getDropX(target, event)].length == 1)
			target = target.parentNode;
		// target should be LI or UL by here...
	} else
		while (target && target.className != 'column')
			target = target.parentNode;// target column

	return target;
}

// gets x coordinate of drop target
function getDropX(target, event) {
	var x = null;
	while (target && target.className != 'column')
		target = target.parentNode;
	if (target) {
		x = 0;
		for (; target.previousSibling; x++)
			target = target.previousSibling;
	}
	return x;
}

// gets y coordinate of drop target
function getDropY(target, event) {
	var y = null;
	if (target.tagName == 'LI') {
		y = 0;
		if (isAbove(event.pageY, target))
			y++;
		for (; target.previousSibling; y++)
			target = target.previousSibling;
	} else if (target.tagName == 'UL') {
		y = 0;
		if (isAbove(event.pageY, target))
			y++;
	}
	return y;
}

// returns true if y position is above target element midpoint
function isAbove(pageY, target) {
	return pageY - window.scrollY - target.getBoundingClientRect().top > target.clientHeight / 2;
}

// clears droptarget styles
function clearDropTarget() {
	if (dropTarget) {
		dropTarget.style.border = null;
		dropTarget.style.margin = null;
	}
	dropTarget = null;
}

var tooltipTimeout = null;
// adds tootlips to truncated text
function updateTooltips() {
	if (tooltipTimeout) clearTimeout(tooltipTimeout);

	tooltipTimeout = setTimeout(function() {
		tooltipTimeout = null;
		var elements = document.querySelectorAll('#main li a');
		for (var i = 0; i < elements.length; i++) {
			var element = elements[i];
			if (element.clientWidth + 1 < element.scrollWidth) {
				element.title = element.title || element.textContent;
			} else if (element.title === element.textContent) {
				element.title = '';
			}
		}
	}, 100);
}

// gets function that returns children of node
function getChildrenFunction(node) {
	switch(node.id) {
		case 'top':
			return function(callback) {
				if (chrome.topSites)
					chrome.topSites.get(function(result) {
						result = result.filter(function(node) {
							return node.url && !node.url.startsWith(location.origin);
						});
						callback(result.slice(0, getConfig('number_top')));
					});
				else
					callback([]);
			};
		case 'recent':
			return function(callback) {
				chrome.bookmarks.getRecent(getConfig('number_recent'), function(result) {
					callback(result);
				});
			};
		case 'closed':
			return function(callback) {
				getClosed(function(result) {
					callback(result);
				});
			};
		default:
			if (node.children)
				return function(callback) {
					callback(node.children);
				};
			else
				return function(callback) {
					chrome.bookmarks.getSubTree(node.id, function(result) {
						if (result)
							callback(result[0].children);
						else {
							// remove missing bookmark locations
							if (coords[node.id])
								removeRow(coords[node.id].x, coords[node.id].y);
						}
					});
				};
	}
}

// gets the subtree for given id
function getSubTree(id, callback) {
	switch(id) {
		case 'top':
			callback([{ title: L('Most visited'), id: 'top', children: true}]);
			break;
		case 'recent':
			callback([{ title: L('Recent bookmarks'), id: 'recent', children: true }]);
			break;
		case 'closed':
			callback([{ title: L('Recently closed'), id: 'closed', children: true }]);
			break;
		default:
			chrome.bookmarks.getSubTree(id, function(result) {
				if (result)
					callback(result);
				else {
					// remove missing bookmark locations
					if (coords[id])
						removeRow(coords[id].x, coords[id].y);
				}
			});
	}
}

// sets css classes for node
function setClass(target, node, isopen) {
	if (node.className)
		target.classList.add(node.className);
	if (node.children)
		target.classList.add('folder');
	if (isopen)
		target.classList.add('open');
	else
		target.classList.remove('open');

	switch(node.id) {
		case 'top':
		case 'recent':
		case 'closed':
		case 'empty':
			target.classList.add(node.id);
	}
}

var iconProvider = 4;

// checks whether the host is local or on a private network
function isLocalHost(u) {
	if (u.protocol === 'file:') return true;
	var h = u.hostname.toLowerCase();
	if (h === 'localhost' || h === '::1' || h === '[::1]') return true;
	if (/\.localhost$|\.local$|\.internal$|\.lan$|\.home$/.test(h)) return true;
	return /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h);
}

// creates a vector icon element tinted with currentColor
function svgIcon(name) {
	var div = document.createElement('div');
	div.className = 'icon icon-' + name;
	return div;
}

// gets best icon for a node
function getIcon(node) {
	var url = null,
		url2x = null;
	if (node.icons) {
		var size;
		for (var i in node.icons) {
			var iconInfo = node.icons[i];
			if (iconInfo.url && (!size || (iconInfo.size < size && iconInfo.size > 15))) {
				url = iconInfo.url;
				if (iconInfo.size > 31) url2x = iconInfo.url;
				size = iconInfo.size;
			}
		}
	} else if (node.icon) {
		url = node.icon;
	} else if (node.url && iconProvider != 0) {
		try {
			var u = new URL(node.url);
			if (u.protocol === "about:") {
				return svgIcon('apps');
			} else if (u.protocol === "file:") {
				return svgIcon('page');
			} else if (isLocalHost(u)) {
				// local/private network: get the icon directly from the site
				url = u.origin + '/favicon.ico';
			} else if (iconProvider == 1) {
				url = u.origin + '/favicon.ico';
			} else if (iconProvider == 2) {
				url = 'https://t2.gstatic.com/faviconV2?url=' + u.origin + '&size=16&type=FAVICON&client=SOCIAL&fallback_opts=TYPE,SIZE,URL';
				url2x = 'https://t2.gstatic.com/faviconV2?url=' + u.origin + '&size=32&type=FAVICON&client=SOCIAL&fallback_opts=TYPE,SIZE,URL';
			} else if (iconProvider == 3) {
				url = 'https://quintessential-jade-termite.faviconkit.com/' + u.hostname + '/16';
				url2x = 'https://quintessential-jade-termite.faviconkit.com/' + u.hostname + '/32';
			} else if (iconProvider == 4) {
				url = 'https://external-content.duckduckgo.com/ip3/' + u.hostname + '.ico';
			} else if (iconProvider == 5) {
				url = 'https://s.qwant.com/fav/x/x/' + u.hostname.replace('.', '_') + '.ico';
			} else if (iconProvider == 6) {
				url = 'https://favicon.yandex.net/favicon/v2/' + u.hostname + '?size=16';
				url2x = 'https://favicon.yandex.net/favicon/v2/' + u.hostname + '?size=32';
			}
		} catch (e) {
			console.error(e);
		}
	}
	var icon = document.createElement(url ? 'img' : 'div');
	icon.className = 'icon';
	icon.src = url;
	if (url2x) icon.srcset = url2x + ' 2x';
	// do not send a referrer to favicon providers
	icon.referrerPolicy = 'no-referrer';
	icon.alt = ' ';
	// replace broken favicons with a vector globe
	icon.onerror = function() {
		var fallback = svgIcon('globe');
		if (this.parentNode)
			this.parentNode.replaceChild(fallback, this);
	};
	return icon;
}

// toggle folder open state
function toggle(node, a) {
	var isopen = a.open;
	setClass(a, node, !isopen);
	a.open = !isopen;
	if (isopen) {
		// close folder
		storageSet('open.' + node.id, null);
		if (a.nextSibling){
			// auto-close child folders
			if (getConfig('auto_close')) {
				var children = (a.nextSibling.tagName == 'DIV' ? a.nextSibling.firstChild : a.nextSibling).children;
				for (var i=0; i<children.length; i++) {
					var child = children[i].firstChild;
					if (child.open)
						child.onclick();
				}
			}
			// close folder
			animate(node, a, isopen);
		}
	} else {
		// open folder
		storageSet('open.' + node.id, true);
		// auto-close sibling folders
		if (getConfig('auto_close')) {
			var siblings = a.parentNode.parentNode.children;
			for (var i=0; i<siblings.length; i++) {
				var sibling = siblings[i].firstChild;
				if (sibling != a && sibling.open)
					sibling.onclick();
			}
		}
		// open folder
		if (a.nextSibling)
			animate(node, a, isopen);
		else
			getChildrenFunction(node)(function(result) {
				if (!a.nextSibling && a.open) {
					renderAll(result, a.parentNode);
					animate(node, a, isopen);
				}
			});
	}
}

// smoothly open or close folder
function animate(node, a, isopen) {
	// TODO: fix nested animations
	// wrapper needed for inner height value
	var wrap = a.nextSibling;
	if (a.animationHandle) {
		// clear last animation
		clearTimeout(a.animationHandle);
		a.animationHandle = null;
	} else {
		// start animation
		wrap.style.height = isopen ? wrap.firstChild.clientHeight + 'px' : 0;
		wrap.style.opacity = isopen ? 1 : 0;
	}
	// requestAnimationFrame twice to ensure at least one frame has passed
	requestAnimationFrame(function() {
		requestAnimationFrame(function() {
			if (wrap) {
				wrap.className = 'wrap';
				wrap.style.height = isopen ? 0 : wrap.firstChild.clientHeight + 'px';
				wrap.style.opacity = isopen ? 0 : 1;
				wrap.style.pointerEvents = isopen ? 'none' : null;
			}
		});
	});

	var duration = scale(getConfig('slide'), .2, 1) * 1000;
	a.animationHandle = setTimeout(function() {
		a.animationHandle = null;
		if (isopen)
			a.parentNode.removeChild(wrap);
		else {
			wrap.className = null;
			wrap.removeAttribute('style');
		}
		wrap = null;
	}, duration);
}

// opens immediate children of given node in new tabs
function openLinks(node) {
	chrome.tabs.getCurrent(function(tab) {
		getChildrenFunction(node)(function(result) {
			for (var i = 0; i < result.length; i++)
				openLink(result[i], 2);
		});
	});
}

// opens given node
function openLink(node, newtab) {
	var url = node.url;
	if (url) {
		chrome.tabs.getCurrent(function(tab) {
			if (newtab)
				chrome.tabs.create({url: url, active: (newtab == 1)});
			else
				chrome.tabs.update(tab.id, {url: url});
		});
	}
}

var columns; // columns[x][y] = id
var root; // root[] = id
var coords; // coords[id] = {x:x, y:y}
var special = ['top', 'recent', 'closed'];

// ensure root folders are included
function verifyColumns() {
	// default layout
	if (columns.length === 0) {
		columns.push([]);
		columns.push(special.filter(function(a) {
			return getConfig('show_' + a) != false;
		}));
	}

	// find missing root items
	var missing = root.slice(0);
	for (var x = 0; x < columns.length; x++) {
		for (var y = 0; y < columns[x].length; y++) {
			var i = missing.indexOf(columns[x][y]);
			if (i > -1)
				missing.splice(i, 1);
		}
	}

	// add missing root items
	var column = columns[0];
	for (var i = 0; i < missing.length; i++) {
		if (getConfig('show_' + missing[i]) != false)
			column.push(missing[i]);
	}

	// populate coordinate map
	coords = {};
	for (var x = 0; x < columns.length; x++) {
		for (var y = 0; y < columns[x].length; y++) {
			coords[columns[x][y]] = { x: x, y: y};
		}
		if (columns[x].length === 0) {
			columns.splice(x, 1);
			x--;
		}
	}
}

// init root node ids from the full bookmark tree
function initRoot(result) {
	if (root) return;
	var nodes = result[0].children;
	root = special.slice(0);

	for (var i = 0; i < nodes.length; i++)
		root.push(nodes[i].id);
}

// load columns from storage or default
function loadColumns(useSnapshot) {
	columns = [];
	for (var x = 0; ; x++) {
		var row = [];
		for (var y = 0; ; y++) {
			var id = storage['column.' + x + '.' + y];
			if (id) row.push(id); else break;
		}
		if (row.length > 0) columns.push(row); else break;
	}

	if (root) {
		verifyColumns();
		renderColumns(useSnapshot);
	} else {
		chrome.bookmarks.getTree(function(result) {
			initRoot(result);
			verifyColumns();
			renderColumns(useSnapshot);
		});
	}
}

// saves current column configuration to storage
function saveColumns() {
	// clear previous config
	for (var key in storage)
		if (/^column\./.test(key))
			storageSet(key, null);
	verifyColumns();
	// save new config
	for (var x = 0; x < columns.length; x++) {
		for (var y = 0; y < columns[x].length; y++) {
			storageSet('column.' + x + '.' + y, columns[x][y]);
		}
	}
	// refresh
	loadColumns();
}

// creates and saves a new column
function addColumn(ids, index) {
	var column = ids.slice(0);
	// remove previous locations
	for (var x = 0; x < columns.length; x++) {
		for (var y = 0; y < columns[x].length; y++ ) {
			if (ids.indexOf(columns[x][y]) > -1) {
				columns[x].splice(y, 1);
				y--;
			}
		}
	}
	// insert new id
	if (index == null)
		index = columns.length;
	columns.splice(Math.min(index, columns.length), 0, column);

	// save
	saveColumns();
}

// removes given column
function removeColumn(index) {
	columns.splice(index, 1);
	saveColumns();
}

// creates and saves a new row
function addRow(id, xpos, ypos) {
	if (ypos == null)
		ypos = columns[xpos].length;

	// remove previous locations
	for (var x = 0; x < columns.length; x++) {
		var i = columns[x].indexOf(id);
		if (i > -1) {
			columns[x].splice(i, 1);
			if (x == xpos && ypos > i)
				ypos--;
		}
		if (columns[x].length === 0) {
			columns.splice(x, 1);
			x--;
			if (xpos > x)
				xpos--;
		}
	}
	// insert new id
	columns[xpos].splice(Math.min(ypos, columns[xpos].length), 0, id);

	// save
	saveColumns();
}

// removes given row
function removeRow(xpos, ypos) {
	columns[xpos].splice(ypos, 1);
	saveColumns();
}

// get recently closed tabs
function getClosed(callback) {
	var maxResults = getConfig('number_closed');
	chrome.sessions.getRecentlyClosed({}, function(sessions) {
		var nodes = [];
		for (var i = 0; i < sessions.length && nodes.length < maxResults; i++) {
			(function(session) {
				if (session.window && session.window.tabs.length == 1)
					session.tab = session.window.tabs[0];

				if (!session.tab || session.tab.url && !session.tab.url.startsWith(location.origin))
					nodes.push({
						title: session.tab ? session.tab.title : session.window.tabs.length + ' Tabs',
						url: session.tab ? session.tab.url : null,
						className: session.window ? 'window' : null,
						action: function() {
							chrome.sessions.restore(session.window ? session.window.sessionId : session.tab.sessionId, function(session) {
								refreshClosed();
							});
							return false;
						}
					});
			})(sessions[i]);
		}
		callback(nodes);
	});
}

// refresh recently closed tab lists
function refreshClosed() {
	var targets = [];
	var folders = document.getElementsByClassName('closed');
	for (var i = 0; i < folders.length; i++) {
		var a = folders[i];
		if (a.nextSibling) {
			a.parentNode.removeChild(a.nextSibling);
			targets.push(a.parentNode);
		}
	}
	if (folders.length === 0 && coords['closed']) {
		var target = document.getElementsByClassName('column')[coords['closed'].x];
		target.removeChild(target.firstChild);
		targets.push(target);
	}

	getChildrenFunction({id: 'closed'})(function(result) {
		for (var i = 0; i < targets.length; i++)
			renderAll(result, targets[i]);
	});
}

// options : default values
var config = {
	language: 'auto',
	font: 'Sans-serif',
	font_size: 16,
	font_weight: 400,
	theme: 'Default',
	font_color: '#d8d2f0',
	background_color: '#1e1035',
	highlight_color: '#7b33e6',
	highlight_font_color: '#ffffff',
	shadow_color: '#7b33e6',
	background_image_file: '',
	background_image: '',
	background_align: 'left top',
	background_repeat: 'repeat',
	background_size: 'auto',
	shadow_blur: 1,
	highlight_round: 1.35,
	fade: 1,
	spacing: 1,
	width: 1,
	h_pos: 1,
	v_margin: 1,
	slide: 1,
	hide_options: 0,
	lock: 0,
	show_top: 1,
	show_recent: 1,
	show_closed: 1,
	show_root: 0,
	newtab: 0,
	remember_open: 1,
	auto_close: 0,
	auto_scale: 1,
	css: '',
	number_top: 12,
	number_closed: 10,
	number_recent: 10,
	icon_provider: 4
};

// color theme values
var themes = {
	Default: {},
	'Firefox Light': {
		font_color: '#20123a',
		background_color: '#f9f9fb',
		highlight_color: '#0060df',
		highlight_font_color: '#ffffff',
		shadow_color: '#0060df'
	},
	Classic: {
		font_color: '#000000',
		background_color: '#ffffff',
		highlight_color: '#3399ff',
		highlight_font_color: '#ffffff',
		shadow_color: '#97cbff'
	},
	Dusk: {
		font_color: '#c8b9be',
		background_color: '#56546b',
		highlight_color: '#494d5a',
		highlight_font_color: '#ffd275',
		shadow_color: '#000000'
	},
	Elegant: {
		font_color: '#888888',
		background_color: '#f6f6f6',
		highlight_color: '#ffffff',
		highlight_font_color: '#000000',
		shadow_color: '#aaaaaa'
	},
	Frosty: {
		font_color: '#3e5e82',
		background_color: '#e4eef3',
		highlight_color: '#0080c0',
		highlight_font_color: '#ffffff',
		shadow_color: '#8080ff'
	},
	Hacker: {
		font_color: '#00ff00',
		background_color: '#000000',
		highlight_color: '#00ff00',
		highlight_font_color: '#000000',
		shadow_color: '#ff0000'
	},
	Melon: {
		font_color: '#594526',
		background_color: '#f8ffe1',
		highlight_color: '#ff8000',
		highlight_font_color: '#ffff80',
		shadow_color: '#ff80c0'
	},
	Midnight: {
		font_color: '#bfdfff',
		background_color: '#101827',
		highlight_color: '#000000',
		highlight_font_color: '#80ecff',
		shadow_color: '#0080ff'
	},
	Slate: {
		font_color: '#555555',
		background_color: '#b7babf',
		highlight_color: '#aaaaaa',
		highlight_font_color: '#000000',
		shadow_color: '#2a2a2a'
	},
	Trees: {
		font_color: '#cdd088',
		background_color: '#566157',
		highlight_color: '#4d674b',
		highlight_font_color: '#ffff80',
		shadow_color: '#183010'
	},
	Valentine: {
		font_color: '#895fc2',
		background_color: '#eae1ff',
		highlight_color: '#ffb7f0',
		highlight_font_color: '#f00000',
		shadow_color: '#ffffff'
	},
	Warm: {
		font_color: '#824100',
		background_color: '#ffeedd',
		highlight_color: '#fffae8',
		highlight_font_color: '#800000',
		shadow_color: '#d98764'
	}
};
var theme = {};

// UI strings per locale (ru: translated with Yandex Translate, polished for
// context; uk/pl: aligned with the Mozilla l10n glossary)
var STR = {
	ru: {
	'New Tab': 'Новая вкладка',
	'Settings': 'Настройки',
	'Appearance': 'Оформление',
	'Import/Export': 'Импорт/экспорт',
	'Advanced': 'Расширенные',
	'Content': 'Содержимое',
	'Font': 'Шрифт',
	'Colors': 'Цвета',
	'Layout': 'Расположение',
	'Animation': 'Анимация',
	'Open links in': 'Открывать ссылки в',
	'Current tab': 'Текущая вкладка',
	'New tab': 'Новая вкладка',
	'New tab (background)': 'Новая вкладка (в фоне)',
	'Get website icons from': 'Источник значков сайтов',
	'Auto (browser language)': 'Автоматически (язык браузера)',
	'Language': 'Язык',
	'Lock columns': 'Заблокировать колонки',
	'Remember open folders': 'Запоминать открытые папки',
	'Auto-close folders': 'Автоматически закрывать папки',
	'Show top-level folders': 'Показывать папки верхнего уровня',
	'Hide options button': 'Скрыть кнопку настроек',
	'Most visited': 'Часто посещаемые',
	'Recent bookmarks': 'Недавние закладки',
	'Recently closed': 'Недавно закрытые',
	'Number of items': 'Количество элементов',
	'Size': 'Размер',
	'Weight': 'Насыщенность',
	'Theme': 'Тема',
	'Text': 'Текст',
	'Background': 'Фон',
	'Highlight': 'Подсветка',
	'Highlight text': 'Текст подсветки',
	'Shadow': 'Тень',
	'Item spacing': 'Интервал между элементами',
	'Top margin': 'Верхний отступ',
	'Column width': 'Ширина колонки',
	'Align': 'Выравнивание',
	'Scale with window size': 'Масштабировать по размеру окна',
	'Shadow size': 'Размер тени',
	'Corner roundness': 'Скругление углов',
	'Highlight fade time': 'Время затухания подсветки',
	'Folder open time': 'Время открытия папки',
	'Background image': 'Фоновое изображение',
	'URL': 'URL-адрес',
	'Local file': 'Локальный файл',
	'Original': 'Оригинальный',
	'Full': 'Заполнить',
	'Best fit': 'Вписать',
	'Tiling': 'Повторение',
	'Tile': 'Замостить',
	'Horizontal': 'По горизонтали',
	'Vertical': 'По вертикали',
	'None': 'Нет',
	'Top left': 'Сверху слева',
	'Top': 'Сверху',
	'Top right': 'Сверху справа',
	'Left': 'Слева',
	'Center': 'По центру',
	'Right': 'Справа',
	'Bottom left': 'Снизу слева',
	'Bottom': 'Снизу',
	'Bottom right': 'Снизу справа',
	'Export Settings': 'Экспорт настроек',
	'Import Settings': 'Импорт настроек',
	'Generated CSS': 'Сгенерированный CSS',
	'Custom CSS': 'Пользовательский CSS',
	'Thin': 'Тонкий',
	'Extra Light': 'Особо светлый',
	'Light': 'Светлый',
	'Regular': 'Обычный',
	'Medium': 'Средний',
	'Semi Bold': 'Полужирный',
	'Bold': 'Жирный',
	'Extra Bold': 'Особо жирный',
	'Heavy': 'Плотный',
	'Open all links in folder': 'Открыть все ссылки в папке',
	'History': 'История',
	'Clear browsing data': 'Очистить данные браузера',
	'Create new column': 'Создать новую колонку',
	'Move folder up': 'Переместить папку вверх',
	'Move folder down': 'Переместить папку вниз',
	'Move folder left': 'Переместить папку влево',
	'Move folder right': 'Переместить папку вправо',
	'Remove folder': 'Убрать папку',
	'Move column left': 'Переместить колонку влево',
	'Move column right': 'Переместить колонку вправо',
	'Remove column': 'Убрать колонку',
	'Paste exported settings here': 'Вставьте экспортированные настройки сюда',
	'Import successful!': 'Импорт выполнен успешно!',
	'Import error! Please check if your settings are valid JSON.': 'Ошибка импорта! Проверьте, что настройки — корректный JSON.',
	'Image must be less than 2 MB.': 'Размер изображения не должен превышать 2 МБ.',
	'Reset to default': 'Вернуть значение по умолчанию',
	'Options': 'Настройки',
	'Close': 'Закрыть',
	'< Empty >': '< Пусто >'
	},
	uk: {
		'New Tab': 'Нова вкладка',
		'Settings': 'Налаштування',
		'Appearance': 'Оформлення',
		'Import/Export': 'Імпорт/Експорт',
		'Advanced': 'Додатково',
		'Content': 'Вміст',
		'Font': 'Шрифт',
		'Colors': 'Кольори',
		'Layout': 'Розкладка',
		'Animation': 'Анімація',
		'Open links in': 'Відкривати посилання у',
		'Current tab': 'Поточна вкладка',
		'New tab': 'Нова вкладка',
		'New tab (background)': 'Нова вкладка (у фоні)',
		'Get website icons from': 'Джерело значків сайтів',
		'Auto (browser language)': 'Автоматично (мова браузера)',
		'Language': 'Мова',
		'Lock columns': 'Заблокувати стовпці',
		'Remember open folders': 'Запам\'ятовувати відкриті папки',
		'Auto-close folders': 'Автоматично закривати папки',
		'Show top-level folders': 'Показувати папки верхнього рівня',
		'Hide options button': 'Приховати кнопку налаштувань',
		'Most visited': 'Найбільш відвідувані',
		'Recent bookmarks': 'Останні закладки',
		'Recently closed': 'Нещодавно закриті',
		'Number of items': 'Кількість елементів',
		'Size': 'Розмір',
		'Weight': 'Насиченість',
		'Theme': 'Тема',
		'Text': 'Текст',
		'Background': 'Фон',
		'Highlight': 'Підсвічування',
		'Highlight text': 'Текст підсвічування',
		'Shadow': 'Тінь',
		'Item spacing': 'Інтервал між елементами',
		'Top margin': 'Верхній відступ',
		'Column width': 'Ширина стовпця',
		'Align': 'Вирівнювання',
		'Scale with window size': 'Масштабувати за розміром вікна',
		'Shadow size': 'Розмір тіні',
		'Corner roundness': 'Скруглення кутів',
		'Highlight fade time': 'Час згасання підсвічування',
		'Folder open time': 'Час відкриття папки',
		'Background image': 'Фонове зображення',
		'URL': 'URL-адреса',
		'Local file': 'Локальний файл',
		'Original': 'Оригінальний',
		'Full': 'Заповнити',
		'Best fit': 'Вписати',
		'Tiling': 'Повторення',
		'Tile': 'Замостити',
		'Horizontal': 'По горизонталі',
		'Vertical': 'По вертикалі',
		'None': 'Немає',
		'Top left': 'Вгорі ліворуч',
		'Top': 'Вгорі',
		'Top right': 'Вгорі праворуч',
		'Left': 'Ліворуч',
		'Center': 'По центру',
		'Right': 'Праворуч',
		'Bottom left': 'Внизу ліворуч',
		'Bottom': 'Внизу',
		'Bottom right': 'Внизу праворуч',
		'Export Settings': 'Експорт налаштувань',
		'Import Settings': 'Імпорт налаштувань',
		'Generated CSS': 'Згенерований CSS',
		'Custom CSS': 'Власний CSS',
		'Thin': 'Тонкий',
		'Extra Light': 'Дуже світлий',
		'Light': 'Світлий',
		'Regular': 'Звичайний',
		'Medium': 'Середній',
		'Semi Bold': 'Напівжирний',
		'Bold': 'Жирний',
		'Extra Bold': 'Дуже жирний',
		'Heavy': 'Щільний',
		'Open all links in folder': 'Відкрити всі посилання у папці',
		'History': 'Історія',
		'Clear browsing data': 'Очистити дані браузера',
		'Create new column': 'Створити новий стовпець',
		'Move folder up': 'Перемістити папку вгору',
		'Move folder down': 'Перемістити папку вниз',
		'Move folder left': 'Перемістити папку ліворуч',
		'Move folder right': 'Перемістити папку праворуч',
		'Remove folder': 'Прибрати папку',
		'Move column left': 'Перемістити стовпець ліворуч',
		'Move column right': 'Перемістити стовпець праворуч',
		'Remove column': 'Прибрати стовпець',
		'Paste exported settings here': 'Вставте експортовані налаштування сюди',
		'Import successful!': 'Імпорт успішно завершено!',
		'Import error! Please check if your settings are valid JSON.': 'Помилка імпорту! Перевірте, чи є налаштування коректним JSON.',
		'Image must be less than 2 MB.': 'Розмір зображення не може перевищувати 2 МБ.',
		'Reset to default': 'Відновити типове значення',
		'Options': 'Налаштування',
		'Close': 'Закрити',
		'< Empty >': '< Порожньо >'
	},
	pl: {
		'New Tab': 'Nowa karta',
		'Settings': 'Ustawienia',
		'Appearance': 'Wygląd',
		'Import/Export': 'Import/Eksport',
		'Advanced': 'Zaawansowane',
		'Content': 'Zawartość',
		'Font': 'Czcionka',
		'Colors': 'Kolory',
		'Layout': 'Układ',
		'Animation': 'Animacja',
		'Open links in': 'Otwieraj odnośniki w',
		'Current tab': 'Bieżąca karta',
		'New tab': 'Nowa karta',
		'New tab (background)': 'Nowa karta (w tle)',
		'Get website icons from': 'Źródło ikon stron',
		'Auto (browser language)': 'Automatycznie (język przeglądarki)',
		'Language': 'Język',
		'Lock columns': 'Zablokuj kolumny',
		'Remember open folders': 'Zapamiętuj otwarte foldery',
		'Auto-close folders': 'Automatycznie zamykaj foldery',
		'Show top-level folders': 'Pokazuj foldery najwyższego poziomu',
		'Hide options button': 'Ukryj przycisk ustawień',
		'Most visited': 'Najczęściej odwiedzane',
		'Recent bookmarks': 'Ostatnie zakładki',
		'Recently closed': 'Ostatnio zamknięte',
		'Number of items': 'Liczba elementów',
		'Size': 'Rozmiar',
		'Weight': 'Grubość',
		'Theme': 'Motyw',
		'Text': 'Tekst',
		'Background': 'Tło',
		'Highlight': 'Wyróżnienie',
		'Highlight text': 'Tekst wyróżnienia',
		'Shadow': 'Cień',
		'Item spacing': 'Odstępy między elementami',
		'Top margin': 'Margines górny',
		'Column width': 'Szerokość kolumny',
		'Align': 'Wyrównanie',
		'Scale with window size': 'Skaluj według rozmiaru okna',
		'Shadow size': 'Rozmiar cienia',
		'Corner roundness': 'Zaokrąglenie narożników',
		'Highlight fade time': 'Czas zanikania wyróżnienia',
		'Folder open time': 'Czas otwierania folderu',
		'Background image': 'Obraz tła',
		'URL': 'Adres URL',
		'Local file': 'Plik lokalny',
		'Original': 'Oryginalny',
		'Full': 'Wypełnij',
		'Best fit': 'Dopasuj',
		'Tiling': 'Powtarzanie',
		'Tile': 'Powtarzaj',
		'Horizontal': 'Poziomo',
		'Vertical': 'Pionowo',
		'None': 'Brak',
		'Top left': 'Lewy górny',
		'Top': 'Góra',
		'Top right': 'Prawy górny',
		'Left': 'Lewo',
		'Center': 'Środek',
		'Right': 'Prawo',
		'Bottom left': 'Lewy dolny',
		'Bottom': 'Dół',
		'Bottom right': 'Prawy dolny',
		'Export Settings': 'Eksport ustawień',
		'Import Settings': 'Import ustawień',
		'Generated CSS': 'Wygenerowany CSS',
		'Custom CSS': 'Niestandardowy CSS',
		'Thin': 'Cienki',
		'Extra Light': 'Bardzo lekki',
		'Light': 'Lekki',
		'Regular': 'Zwykły',
		'Medium': 'Średni',
		'Semi Bold': 'Półgruby',
		'Bold': 'Pogrubiony',
		'Extra Bold': 'Bardzo pogrubiony',
		'Heavy': 'Ciężki',
		'Open all links in folder': 'Otwórz wszystkie odnośniki w folderze',
		'History': 'Historia',
		'Clear browsing data': 'Wyczyść dane przeglądania',
		'Create new column': 'Utwórz nową kolumnę',
		'Move folder up': 'Przenieś folder w górę',
		'Move folder down': 'Przenieś folder w dół',
		'Move folder left': 'Przenieś folder w lewo',
		'Move folder right': 'Przenieś folder w prawo',
		'Remove folder': 'Usuń folder',
		'Move column left': 'Przenieś kolumnę w lewo',
		'Move column right': 'Przenieś kolumnę w prawo',
		'Remove column': 'Usuń kolumnę',
		'Paste exported settings here': 'Wklej tutaj wyeksportowane ustawienia',
		'Import successful!': 'Import zakończony pomyślnie!',
		'Import error! Please check if your settings are valid JSON.': 'Błąd importu! Sprawdź, czy ustawienia mają poprawny format JSON.',
		'Image must be less than 2 MB.': 'Obraz musi mieć mniej niż 2 MB.',
		'Reset to default': 'Przywróć wartość domyślną',
		'Options': 'Ustawienia',
		'Close': 'Zamknij',
		'< Empty >': '< Pusto >'
	}
};

var lang = 'en';

// translate a string for the current language
function L(s) {
	var dict = STR[lang];
	return dict && dict.hasOwnProperty(s) ? dict[s] : s;
}

// resolve language setting and translate static markup
function initLanguage() {
	var pref = getConfig('language');
	if (pref === 'ru' || pref === 'uk' || pref === 'pl' || pref === 'en')
		lang = pref;
	else {
		var nav = (navigator.language || 'en').substring(0, 2).toLowerCase();
		lang = (nav === 'ru' || nav === 'uk' || nav === 'pl') ? nav : 'en';
	}
	document.documentElement.lang = lang;
	document.title = L(document.title);
	if (lang !== 'en' && STR[lang]) {
		var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null, false);
		var nodes = [];
		while (walker.nextNode()) nodes.push(walker.currentNode);
		for (var i = 0; i < nodes.length; i++) {
			var text = nodes[i].nodeValue;
			var trimmed = text.trim();
			if (trimmed && STR[lang].hasOwnProperty(trimmed))
				nodes[i].nodeValue = text.replace(trimmed, STR[lang][trimmed]);
		}
		var attrs = document.querySelectorAll('[title], [placeholder]');
		for (var j = 0; j < attrs.length; j++) {
			if (attrs[j].title && STR[lang].hasOwnProperty(attrs[j].title))
				attrs[j].title = STR[lang][attrs[j].title];
			if (attrs[j].placeholder && STR[lang].hasOwnProperty(attrs[j].placeholder))
				attrs[j].placeholder = STR[lang][attrs[j].placeholder];
		}
	}
}

// get config value or default
function getConfig(key) {
	var value = storage['options.' + key];
	if (value != null)
		return typeof config[key] === 'number' ? Number(value) : value;
	else
		return (theme.hasOwnProperty(key) ? theme[key] : config[key]);
}

// set config value
function setConfig(key, value) {
	if (value != null)
		storageSet('options.' + key, typeof config[key] === 'number' ? Number(value) : value);
	else {
		storageSet('options.' + key, null);
		value = (theme.hasOwnProperty(key) ? theme[key] : config[key]);
	}
	// special case settings
	if (key == 'language')
		setTimeout(function() { location.reload(); }, 50);
	else if (key == 'lock' || key == 'newtab' || key == 'show_root' || key == 'icon_provider' || key.substring(0,6) == 'number')
		loadColumns();
	else if (key == 'theme') {
		theme = themes[value];
		for (var i in config) {
			if (i != key) {
				onChange(i);
				showConfig(i);
			}
		}
	} else if (key.substring(0,4) == 'show') {
		var id = key.substring(5);
		if (!value) {
			if (coords[id])
				removeRow(coords[id].x, coords[id].y);
			saveColumns();
		} else {
			saveColumns();
		}
	}
	onChange(key, value);
	return value;
}

// map config keys to styles
var styles = {};

function getStyle(key, value) {
	switch(key) {
		case 'font':
			return '#main a { font-family: "' + value + '"; }';
		case 'font_size':
			return '#main a { font-size: ' + (value / 10) + 'em; }';
		case 'font_weight':
			return '#main a { font-weight: ' + value + '; }';
		case 'font_color':
			// folder titles have a stronger base rule and must be overridden too
			return '#main a, #main a.folder { color: ' + value + '; }';
		case 'background_color':
			return 'body { background-color: ' + value + '; background-image: none; }';
		case 'background_image':
			return 'body { background-image: url(' + value + '); }';
		case 'background_image_file':
			return 'body { background-image: url(' + value + '); }';
		case 'background_align':
			return 'body { background-position: ' + value + '; }';
		case 'background_repeat':
			return 'body { background-repeat: ' + value + '; }';
		case 'background_size':
			return 'body { background-size: ' + value + '; }';
		case 'highlight_font_color':
			return '#main a:hover { color: ' + value + '; }';
		case 'highlight_color':
			return '#main a:hover { background-color: color-mix(in srgb, ' + value + ' 45%, transparent); }';
		case 'shadow_color':
			return '#main a:hover { box-shadow: 0 0 ' + scale(getConfig('shadow_blur'), 7, 100) + 'px color-mix(in srgb, ' + value + ' 55%, transparent); }';
		case 'shadow_blur':
			return '#main a:hover { box-shadow: 0 0 ' + scale(value, 7, 100) + 'px color-mix(in srgb, ' + getConfig('shadow_color') + ' 55%, transparent); }';
		case 'highlight_round':
			return '#main a { border-radius: ' + scale(value, .2, 1.5) + 'em; }';
		case 'fade':
			return '#main a { transition-duration: ' + scale(value, .2, 1) + 's; }';
		case 'slide':
			return '.wrap { transition-duration: ' + scale(value, .2, 1) + 's; }';
		case 'spacing':
			return '#main a { line-height: ' + scale(value, 2, 5.6, .8) + '; ' +
							'padding-left: ' + scale(value, .8, 2, .4) + 'em; ' +
							'padding-right: ' + scale(value, .8, 2, .4) + 'em; }';
		case 'width':
			return '#main { width: ' + (getConfig('auto_scale') ?
				scale(value, 80, 100, 20) + '%' :
				scale(value, 1000, 3000, 400) + 'px') + '; }';
		case 'h_pos':
			var margin = 100 - scale(getConfig('width'), 80, 100, 20);
			return '#main { left: ' + scale(value, 0, margin/2, -margin/2) + '%; }';
		case 'v_margin':
			return '#main { margin-top: ' + (getConfig('auto_scale') ?
				scale(value, 5, 20) + '%' :
				scale(value, 80, 600) + 'px') + '; }';
		case 'hide_options':
			return '#options_button { opacity: 0; }';
		case 'css':
			return value;
		case 'auto_scale':
			return value ? null : '#main { margin-top: 80px; width: 1000px; }';
		default:
			return null;
	}
}

// scales input value from [0,1,2] to [min,mid,max]
function scale(value, mid, max, min) {
	min = min || 0;
	return value > 1 ?
		mid + (value - 1) * (max - mid) :
		min + value * (mid - min);
}

// gets rgb representation of hex color
function hexToRgb(hex) {
	hex = /[a-f\d]{6}/i.exec(hex);
	var bigint = parseInt(hex, 16);
	var r = (bigint >> 16) & 255;
	var g = (bigint >> 8) & 255;
	var b = bigint & 255;
	return r + "," + g + "," + b;
}

// apply config value change
function onChange(key, value) {
	if (value == null)
		value = getConfig(key);

	if (value != config[key]) {
		var css = getStyle(key, value);
		if (css) {
			var style;
			if (styles.hasOwnProperty(key))
				style = styles[key];
			else {
				style = document.createElement('style');
				styles[key] = style;
			}
			document.head.appendChild(style);

			// add style rules
			style.innerText = css;
		}
	} else if (styles.hasOwnProperty(key)) {
		// remove rules
		styles[key].parentNode.removeChild(styles[key]);
		delete styles[key];
	}
	// refresh dependent values
	if (key == 'width')
		onChange('h_pos');
	else if (key == 'shadow_blur')
		onChange('shadow_color');
	else if (key == 'auto_scale') {
		onChange('width');
		onChange('v_margin');
	} else if (key == 'icon_provider') {
		iconProvider = value;
	}

	// update options panel
	if (!settingsInitialized)
		return;

	// show/hide default button
	var input = document.getElementById('options_' + key);
	if (input) {
		var isDefault = value == (theme.hasOwnProperty(key) ? theme[key] : config[key]);
		input.reset.style.visibility = (isDefault ? 'hidden' : null);
		if (input.swatch)
			input.swatch.value = value;
	}
}

// loads config settings
function loadSettings() {
	// load theme
	theme = themes[getConfig('theme')] || {};
	// load settings
	for (var key in config)
		if (key === 'background_image_file')
			setTimeout(function() { onChange('background_image_file'); }, 0);
		else
			onChange(key);
}

// apply config values to input controls
function showConfig(key) {
	var input = document.getElementById('options_' + key);
	if (!input || input.type === 'file')
		return;

	input[input.type === 'checkbox' ? 'checked' : 'value'] = getConfig(key);
}

// initialize config settings
function initConfig(key) {
	var input = document.getElementById('options_' + key);
	if (!input)
		return;

	if (input.type == 'color') {
		input.type = 'text';
		input.className = 'color';
		var swatch = document.createElement('input');
		swatch.type = 'color';
		swatch.value = input.value;
		swatch.oninput = function(event) {
			input.value = this.value;
			return input.onchange(event);
		};
		input.swatch = swatch;
		input.parentNode.appendChild(swatch);
	}
	input.onchange = function(event) {
		if (input.type == 'file') {
			// load file
			if (event.target.files.length == 1) {
				var file = event.target.files[0];
				if (file.size > 2097152) {
					input.value = null;
					alert(L('Image must be less than 2 MB.'));
					return false;
				}
				var reader = new FileReader();
				reader.onload = function(f) {
					if (f.target.result)
						setConfig(key, f.target.result);
				};
				reader.readAsDataURL(file);
			}
		} else
			setConfig(key, input.type == 'checkbox' ? Number(input.checked) : input.value);
	};

	var reset = document.createElement('a');
	reset.className = 'revert';
	reset.title = L('Reset to default');
	reset.tabIndex = 0;
	reset.onclick = function() {
		setConfig(key, null);
		showConfig(key);
		return false;
	};

	input.reset = reset;
	input.parentNode.appendChild(reset);
	showConfig(key);
}

var settingsInitialized = false;

// initialize options panel
function initSettings() {
	settingsInitialized = true;

	// options close button
	document.getElementById('options_close_button').onclick = function() {
		showOptions(false);
		return false;
	};

	// options submenu navigation
	var options = document.getElementById('options');
	var nav = document.getElementById('options_nav');
	var index = 0;
	for (var i=0; i<nav.children.length; i++) {
		var a = nav.children[i].firstChild;
		a.onclick = function(e) {
			// clear current style
			nav.children[index].firstChild.classList.remove('current');
			options.getElementsByClassName('section')[index].classList.remove('current');
			// apply new current style
			index = Array.prototype.indexOf.call(nav.children, this.parentNode);
			nav.children[index].firstChild.classList.add('current');
			options.getElementsByClassName('section')[index].classList.add('current');
			// show custom css on advanced tab
			if (index === nav.children.length-1) {
				var allcss = document.getElementById('all_css');
				allcss.value = '';
				for (var key in config) {
					var css = (getStyle(key, getConfig(key)));
					if (css && css.length < 1000 && key != 'css')
						allcss.value += css + '\n';
				}
			}
			// import/export
			if (index === nav.children.length-2) {
				var exports = document.getElementById('options_export');
				var imports = document.getElementById('options_import');
				var replacer = function(key, value) {
					if (key == 'options.background_image_file' || key == 'weather.cache') {
						return undefined;
					}
					return value;
				};
				exports.value = JSON.stringify(storage, replacer);
				imports.value = '';
				imports.placeholder = L('Paste exported settings here');
				imports.onchange = function() {
					try {
						var imported = JSON.parse(imports.value);
						for(var key in imported) {
							storage[key] = imported[key];
						}
						chrome.storage.local.set(imported);
						imports.value = '';
						imports.placeholder = L('Import successful!');
						exports.value = JSON.stringify(storage, replacer);
						loadSettings();
						loadColumns();
						// reload to re-apply language cleanly
						setTimeout(function() { location.reload(); }, 300);
					} catch (e) {
						imports.value = '';
						imports.placeholder = L('Import error! Please check if your settings are valid JSON.');
					}
				};
			}
			return false;
		};
	}

	// add options to hide bookmark folders
	chrome.bookmarks.getTree(function(result) {
		var placeholder = document.getElementById('options_show_bookmarks');
		var nodes = result[0].children;
		for (var i = 0; i < nodes.length; i++) {
			var key = 'show_' + nodes[i].id;
			config[key] = 1;

			var span = document.createElement('span');
			span.innerText = nodes[i].title;

			var input = document.createElement('input');
			input.type = 'checkbox';
			input.id = 'options_' + key;

			var label = document.createElement('label');
			label.appendChild(span);
			label.appendChild(input);
			placeholder.appendChild(label);
		}

		// show settings
		for (var key in config)
			initConfig(key);

		loadSettings();

		// load themes
		var select = document.getElementById('options_theme');
		if (select.childNodes.length === 0) {
			for (var i in themes) {
				var option = document.createElement('option');
				option.innerText = i;
				if (i == getConfig('theme'))
					option.selected = 'selected';
				select.appendChild(option);
			}
		}
	});
}

// show options panel
function showOptions(show) {
	document.getElementById('options').style.display = show ? 'block' : 'none';
	if (show) {
		if (!settingsInitialized)
			initSettings();
		for (var key in config)
			showConfig(key);
	}
}

// initialize page (settings, bookmark tree and column data load in parallel)
(function() {
	var settingsReady = false;
	var treeResult = null;
	var initialized = false;

	initStorage(function() {
		settingsReady = true;
		// cached root folder ids let rendering start without waiting for getTree
		var cached = storage['roots'];
		if (cached && !root)
			root = special.concat(cached);
		start();
	});

	// the bookmark tree does not depend on settings, start it right away
	chrome.bookmarks.getTree(function(result) {
		treeResult = result;
		var nodes = result[0].children;
		var ids = [];
		for (var i = 0; i < nodes.length; i++)
			ids.push(nodes[i].id);
		if (JSON.stringify(storage['roots'] || null) !== JSON.stringify(ids))
			storageSet('roots', ids);
		if (root && JSON.stringify(root) !== JSON.stringify(special.concat(ids))) {
			// cached roots were stale, re-render with the fresh set
			root = special.concat(ids);
			if (settingsReady && initialized)
				loadColumns();
		}
		start();
	});

	function start() {
		if (initialized || !settingsReady) return;
		if (!root && !treeResult) return;
		initialized = true;
		initLanguage();
		loadSettings();
		if (!root)
			initRoot(treeResult);
		// first paint may use the cached snapshot; everything else renders fresh
		loadColumns(true);
	}
})();

// keyboard shortcuts
document.addEventListener('keypress', function(event) {
	if (event.keyCode == 13 && event.target && event.target.onclick && event.target.tagName == 'A') {
		event.target.dispatchEvent(new MouseEvent('click'));
		event.preventDefault();
	}
});
document.addEventListener('mousedown', function(event) {
	document.body.classList.add('hide-focus');
});
document.addEventListener('keydown', function(event) {
	document.body.classList.remove('hide-focus');
});

window.onresize = function(event) {
	updateTooltips();
};

// load options panel
document.getElementById('options_button').onclick = function() {
	showOptions(true);
	return false;
};
if (location.search === '?options')
	showOptions(true);

// refresh recently closed
if (chrome.sessions)
	chrome.sessions.onChanged.addListener(refreshClosed);
