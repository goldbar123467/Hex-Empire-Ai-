import { Game } from './Game.js'
import { initializeUI } from './UI.js'

document.addEventListener('DOMContentLoaded', function() {
  const game = new Game();
  window.game = game;
  game.generateRandomMap();

  initializeUI();

  var mapNumberInput = document.getElementById('mapNumberInput');
  var changeMapButton = document.getElementById('changeMapButton');
  changeMapButton.onclick = function() {
    var mapNumber = mapNumberInput.value;
    mapNumber = mapNumber.replace(/\D/g,'');
    if (mapNumber.length > 6) {
      mapNumber = mapNumber.substring(0, 6);
    }
    if (mapNumber == "") {
      mapNumber = Math.floor(Math.random() * 999999);
    } else {
      mapNumber = parseInt(mapNumber, 10);
    }
    game.generateNewMap(mapNumber);
  };

  var randomMapButton = document.getElementById('randomMapButton');
  randomMapButton.onclick = function() {
    game.generateRandomMap();
  };

  // Model selection dropdowns
  const modelSelectors = document.querySelectorAll('.faction-model-select');
  modelSelectors.forEach(function(select) {
    select.addEventListener('change', function() {
      const party = parseInt(this.dataset.party);
      const value = this.value;
      if (value === 'custom') {
        const customInput = this.parentElement.querySelector('.custom-model-input');
        if (customInput) {
          customInput.style.display = 'block';
          customInput.focus();
        }
      } else {
        const customInput = this.parentElement.querySelector('.custom-model-input');
        if (customInput) customInput.style.display = 'none';
        game.setFactionController(party, value);
      }
    });
  });

  // Custom model inputs
  const customInputs = document.querySelectorAll('.custom-model-input');
  customInputs.forEach(function(input) {
    input.addEventListener('change', function() {
      const party = parseInt(this.dataset.party);
      if (this.value.trim()) {
        game.setFactionController(party, this.value.trim());
      }
    });
  });

  // API key input
  const apiKeyInput = document.getElementById('apiKeyInput');
  const apiKeySaveBtn = document.getElementById('apiKeySaveBtn');
  if (apiKeyInput) {
    apiKeyInput.value = game.apiKey;
    if (apiKeySaveBtn) {
      apiKeySaveBtn.addEventListener('click', function() {
        game.setApiKey(apiKeyInput.value.trim());
        this.textContent = 'Saved!';
        setTimeout(() => { this.textContent = 'Save'; }, 1500);
      });
    }
    apiKeyInput.addEventListener('keydown', function(e) {
      if (e.key === 'Enter') {
        game.setApiKey(this.value.trim());
        if (apiKeySaveBtn) {
          apiKeySaveBtn.textContent = 'Saved!';
          setTimeout(() => { apiKeySaveBtn.textContent = 'Save'; }, 1500);
        }
      }
    });
  }

  // Token limit slider
  const tokenLimitSlider = document.getElementById('tokenLimitSlider');
  const tokenLimitLabel = document.getElementById('tokenLimitLabel');
  if (tokenLimitSlider) {
    tokenLimitSlider.addEventListener('input', function() {
      const val = parseInt(this.value);
      game.setTokenLimit(val);
      if (tokenLimitLabel) {
        if (val >= 1000000) tokenLimitLabel.textContent = (val / 1000000).toFixed(1) + 'M';
        else tokenLimitLabel.textContent = (val / 1000).toFixed(0) + 'K';
      }
    });
  }

  // Speed control
  const speedSlider = document.getElementById('speedSlider');
  const speedLabel = document.getElementById('speedLabel');
  if (speedSlider) {
    speedSlider.addEventListener('input', function() {
      const val = parseInt(this.value);
      game.setGameSpeed(val);
      if (speedLabel) {
        if (val === 0) speedLabel.textContent = 'Instant';
        else if (val <= 500) speedLabel.textContent = 'Fast';
        else if (val <= 1500) speedLabel.textContent = 'Normal';
        else speedLabel.textContent = 'Slow';
      }
    });
  }

  // Start battle button — async game loop
  var startBattleButton = document.getElementById('startBattleButton');
  startBattleButton.disabled = true;
  startBattleButton.onclick = async function() {
    if (game.isVictory()) {
      game.generateNewMap(game.mapNumber);
      return;
    }

    if (game.running) return;
    game.running = true;

    mapNumberInput.value = game.mapNumber;
    mapNumberInput.disabled = true;
    changeMapButton.disabled = true;
    randomMapButton.disabled = true;
    startBattleButton.disabled = true;

    // Disable model selectors during game
    modelSelectors.forEach(s => s.disabled = true);
    customInputs.forEach(i => i.disabled = true);

    const maxTurnLimit = 150;

    async function gameLoop() {
      while (!game.isVictory() && game.turns < maxTurnLimit && game.running) {
        await game.runTurn();

        // Wait for game speed delay (skip if instant)
        if (game.gameSpeed > 0) {
          await new Promise(resolve => setTimeout(resolve, game.gameSpeed));
        }
      }

      // Game over
      game.running = false;
      mapNumberInput.disabled = false;
      changeMapButton.disabled = false;
      randomMapButton.disabled = false;
      startBattleButton.disabled = false;
      modelSelectors.forEach(s => s.disabled = false);
      customInputs.forEach(i => i.disabled = false);

      // Log per-model summary with recommended settings
      game.logGameSummary();

      game.replay.enable(game.board);
    }

    gameLoop().catch(err => {
      console.error('Game loop error:', err);
      game.running = false;
      mapNumberInput.disabled = false;
      changeMapButton.disabled = false;
      randomMapButton.disabled = false;
      startBattleButton.disabled = false;
      modelSelectors.forEach(s => s.disabled = false);
      customInputs.forEach(i => i.disabled = false);
    });
  };
});
