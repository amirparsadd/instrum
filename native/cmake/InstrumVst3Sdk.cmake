# Shared by native/vst3 and native/host: fetches the Steinberg VST3 SDK
# (only base, cmake, pluginterfaces and public.sdk — no VSTGUI, docs or
# tutorials) into <binary_dir>/_deps/vst3sdk-src and adds it to the build.
#
# Usage:
#   include(.../native/cmake/InstrumVst3Sdk.cmake)
#   instrum_setup_vst3sdk(${CMAKE_BINARY_DIR})
#
# Sets (in the caller's scope): VST3SDK_SOURCE_DIR, SDK_ROOT,
# public_sdk_SOURCE_DIR, pluginterfaces_SOURCE_DIR.

set(INSTRUM_VST3_SDK_TAG "3cdf9ca5d1f5b1b21e0a86832aa4abe55607bd96" CACHE STRING "vst3sdk git commit/tag")

macro(instrum_setup_vst3sdk BINARY_DIR)
  set(SMTG_ENABLE_VST3_PLUGIN_EXAMPLES OFF CACHE BOOL "" FORCE)
  set(SMTG_ENABLE_VST3_HOSTING_EXAMPLES OFF CACHE BOOL "" FORCE)
  set(SMTG_ENABLE_VSTGUI_SUPPORT OFF CACHE BOOL "" FORCE)
  set(SMTG_ENABLE_AUV2_BUILDS OFF CACHE BOOL "" FORCE)
  set(SMTG_ENABLE_IOS_TARGETS OFF CACHE BOOL "" FORCE)

  set(VST3SDK_SOURCE_DIR "${BINARY_DIR}/_deps/vst3sdk-src")
  if(NOT EXISTS "${VST3SDK_SOURCE_DIR}/public.sdk/CMakeLists.txt")
    message(STATUS "[instrum] fetching VST3 SDK ${INSTRUM_VST3_SDK_TAG} (base, cmake, pluginterfaces, public.sdk)…")
    file(REMOVE_RECURSE "${VST3SDK_SOURCE_DIR}")
    execute_process(
      COMMAND git clone --quiet --depth 1 --filter=blob:none --no-checkout https://github.com/steinbergmedia/vst3sdk.git "${VST3SDK_SOURCE_DIR}"
      RESULT_VARIABLE _instrum_clone_result)
    if(NOT _instrum_clone_result EQUAL 0)
      message(FATAL_ERROR "Could not clone the VST3 SDK. Check network access or pre-populate ${VST3SDK_SOURCE_DIR}.")
    endif()
    execute_process(COMMAND git -C "${VST3SDK_SOURCE_DIR}" fetch --quiet --depth 1 origin "${INSTRUM_VST3_SDK_TAG}" RESULT_VARIABLE _instrum_fetch_result)
    if(NOT _instrum_fetch_result EQUAL 0)
      message(FATAL_ERROR "Could not fetch VST3 SDK commit ${INSTRUM_VST3_SDK_TAG}")
    endif()
    execute_process(COMMAND git -C "${VST3SDK_SOURCE_DIR}" checkout --quiet FETCH_HEAD RESULT_VARIABLE _instrum_checkout_result)
    if(NOT _instrum_checkout_result EQUAL 0)
      message(FATAL_ERROR "Could not check out VST3 SDK commit ${INSTRUM_VST3_SDK_TAG}")
    endif()
    foreach(_submodule base cmake pluginterfaces public.sdk)
      execute_process(COMMAND git -C "${VST3SDK_SOURCE_DIR}" submodule update --init --depth 1 --quiet "${_submodule}" RESULT_VARIABLE _instrum_sub_result)
      if(NOT _instrum_sub_result EQUAL 0)
        message(FATAL_ERROR "Could not initialise VST3 SDK submodule ${_submodule}")
      endif()
    endforeach()
  endif()

  add_subdirectory("${VST3SDK_SOURCE_DIR}" "${BINARY_DIR}/_deps/vst3sdk-build" EXCLUDE_FROM_ALL)

  # The SDK sets these in its own directory scope; package helpers called from
  # our CMakeLists (smtg_add_vst3plugin → smtg_target_add_library_main) read them.
  set(SDK_ROOT "${VST3SDK_SOURCE_DIR}")
  set(public_sdk_SOURCE_DIR "${VST3SDK_SOURCE_DIR}/public.sdk")
  set(pluginterfaces_SOURCE_DIR "${VST3SDK_SOURCE_DIR}/pluginterfaces")
endmacro()
